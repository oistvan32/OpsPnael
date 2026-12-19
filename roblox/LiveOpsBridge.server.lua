-- LiveOpsBridge  (Script → ServerScriptService)
-- Connects your game to the LiveOps Panel website:
--   * gifts:        delivered live (MessagingService ping) or on next join (DataStore queue)
--   * live state:   active sales + update countdown, pushed to every client
--   * announce:     message from the panel shown to all players
--   * playerData:   an admin saved a player's data in the panel. If the player is online they are
--                   KICKED right away, the game saves and releases their data as usual, and only then
--                   (EditSaveWaitSeconds later) is the edit written into your data store. If they try
--                   to rejoin before that, they are kicked again, so the two versions never mix.
--                   (Optional: implement Handlers.ApplyPlayerData to apply edits live without a kick.)
--
-- Requirements: Game Settings → Security → "Enable Studio Access to API Services" (for testing in Studio).
-- Put the ModuleScript "LiveOpsHandlers" next to this script and fill in the TODOs there.

local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local MessagingService = game:GetService("MessagingService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")

local Handlers = require(script.Parent:WaitForChild("LiveOpsHandlers"))

local TOPIC = "LiveOps"
local GiftStore = DataStoreService:GetDataStore("LiveOps_Gifts")
local StateStore = DataStoreService:GetDataStore("LiveOps_State")
local EditStore = DataStoreService:GetDataStore("LiveOps_PlayerEdits")
local CLAIM_TIMEOUT = 10 * 60      -- gift claim older than this (server crashed mid-delivery) can be retried
local EDIT_CLAIM_TIMEOUT = 2 * 60  -- same for player-data edits
local EDIT_SAVE_WAIT = Handlers.EditSaveWaitSeconds or 12
local KICK_MESSAGE = Handlers.EditKickMessage
	or ("An admin updated your data. Please rejoin in about %d seconds."):format(EDIT_SAVE_WAIT + 5)

-- RemoteEvent for the client UI
local remote = ReplicatedStorage:FindFirstChild("LiveOpsRemote") :: RemoteEvent?
if not remote then
	local r = Instance.new("RemoteEvent")
	r.Name = "LiveOpsRemote"
	r.Parent = ReplicatedStorage
	remote = r
end
local Remote = remote :: RemoteEvent

local function retry<T>(fn: () -> T, tries: number?): (boolean, any)
	local n = tries or 3
	local ok, res
	for i = 1, n do
		ok, res = pcall(fn)
		if ok then return true, res end
		task.wait(i * 2)
	end
	warn("[LiveOps] failed after retries:", res)
	return false, res
end

---------------------------------------------------------------------------
-- Live state (sales / countdown)
---------------------------------------------------------------------------
local currentState: any = nil

local function loadState()
	local ok, st = retry(function()
		return StateStore:GetAsync("state")
	end)
	if not ok then return end
	currentState = st or {}
	Handlers.OnState(currentState)
	Remote:FireAllClients("state", currentState)
end

---------------------------------------------------------------------------
-- Player data edits (one entry per player: LiveOps_PlayerEdits/<userId>)
--   { editId, value, store, key, by, at, claimedBy?, claimedAt?, state?, appliedAt?, lastError? }
---------------------------------------------------------------------------
local editJobs: { [number]: boolean } = {} -- userId → this server kicked them and will write the edit

-- ProfileService keeps the real data under .Data and a session lock in .MetaData.ActiveSession.
local function isWrapper(v): boolean
	return type(v) == "table" and v.Data ~= nil and v.MetaData ~= nil
end
local function unwrap(v)
	if isWrapper(v) then return v.Data end
	return v
end

local function updateEdit(key: string, editId: string, change: (any) -> ())
	pcall(function()
		EditStore:UpdateAsync(key, function(old)
			if type(old) ~= "table" or old.editId ~= editId then return nil end -- a newer edit replaced it
			change(old)
			return old
		end)
	end)
end

-- Writes the edit into the game's own data store entry, AFTER the player has left and the game saved.
-- Returns true when written. Keeps the entry's UserIds/metadata. For ProfileService entries only .Data is
-- replaced, and only once the session lock has been released (otherwise it waits and tries again).
local function writeEditToStore(edit): (boolean, string?)
	if type(edit.store) ~= "string" or type(edit.key) ~= "string" then
		return false, "edit has no data store / key (update the panel)"
	end
	local store = DataStoreService:GetDataStore(edit.store)
	for attempt = 1, 10 do
		-- a newer edit may have replaced this one while we waited
		local okCur, cur = pcall(EditStore.GetAsync, EditStore, tostring(edit.userId))
		if okCur and (type(cur) ~= "table" or cur.editId ~= edit.editId) then
			return false, "replaced by a newer edit"
		end
		local locked = false
		local ok, err = pcall(function()
			store:UpdateAsync(edit.key, function(old, keyInfo)
				locked = false
				local userIds = keyInfo and keyInfo:GetUserIds() or nil
				local meta = keyInfo and keyInfo:GetMetadata() or nil
				if isWrapper(old) then
					if old.MetaData.ActiveSession ~= nil then
						locked = true -- still loaded by a server (ours is releasing, or the player rejoined)
						return nil
					end
					old.Data = unwrap(edit.value)
					return old, userIds, meta
				end
				return edit.value, userIds, meta
			end)
		end)
		if ok and not locked then return true end
		if not ok then warn("[LiveOps] writing edit failed (retrying):", err) end
		task.wait(locked and 5 or attempt * 2)
	end
	return false, "could not write the edit (data still locked by a server?)"
end

-- Called when the player is (or just joined) on this server and an edit may be waiting.
local function processEdit(player: Player)
	local uid = player.UserId
	if editJobs[uid] then
		-- we are already writing an edit for them (they rejoined too early)
		if player.Parent then player:Kick(KICK_MESSAGE) end
		return
	end
	local key = tostring(uid)
	local okGet, cur = pcall(EditStore.GetAsync, EditStore, key)
	if not okGet or type(cur) ~= "table" or cur.appliedAt or cur.value == nil then return end

	-- Take the job, unless another server / the panel is writing it right now.
	local edit, mine = nil, false
	pcall(function()
		EditStore:UpdateAsync(key, function(old)
			edit, mine = nil, false
			if type(old) ~= "table" or old.appliedAt or old.value == nil then return nil end
			edit = old
			if old.claimedBy and (os.time() - (old.claimedAt or 0)) < EDIT_CLAIM_TIMEOUT then return nil end
			old.claimedBy = game.JobId
			old.claimedAt = os.time()
			old.state = "kicking"
			old.lastError = nil
			mine = true
			return old
		end)
	end)
	if not edit then return end
	edit.userId = edit.userId or uid

	-- Optional live apply (no kick) when the game implements it.
	if mine and type(Handlers.ApplyPlayerData) == "function" and player.Parent then
		local good, res = pcall(Handlers.ApplyPlayerData, player, unwrap(edit.value), edit.value)
		if good and res == true then
			updateEdit(key, edit.editId, function(e)
				e.appliedAt = os.time(); e.appliedBy = game.JobId; e.state = "applied"; e.claimedBy = nil; e.claimedAt = nil
			end)
			print(("[LiveOps] applied edit %s live to %s"):format(tostring(edit.editId), player.Name))
			return
		end
	end

	-- Kick → the game saves + releases their data → wait → write the edit over it.
	-- Also done when another writer owns the job: our kick makes the game save once more, so we write
	-- the same edit again afterwards (writing the same edit twice is harmless).
	editJobs[uid] = true
	if player.Parent then player:Kick(KICK_MESSAGE) end
	print(("[LiveOps] kicked %s for a data edit, writing in %ds"):format(player.Name, EDIT_SAVE_WAIT))
	task.delay(EDIT_SAVE_WAIT, function()
		local written, why = writeEditToStore(edit)
		if mine then
			updateEdit(key, edit.editId, function(e)
				e.claimedBy = nil; e.claimedAt = nil
				if written then
					e.appliedAt = os.time(); e.appliedBy = game.JobId; e.state = "applied"; e.lastError = nil
				else
					e.state = "error"; e.lastError = why
				end
			end)
		end
		if written then
			print(("[LiveOps] wrote edit %s for user %d"):format(tostring(edit.editId), uid))
		else
			warn("[LiveOps] edit not written:", why)
		end
		editJobs[uid] = nil
	end)
end

---------------------------------------------------------------------------
-- Gifts
---------------------------------------------------------------------------
local delivering: { [number]: boolean } = {}

local function claim(key: string): any
	local claimed = nil
	local ok, err = pcall(function()
		GiftStore:UpdateAsync(key, function(old)
			claimed = nil
			if old == nil then return nil end -- already delivered / revoked
			if old.claimedBy and (os.time() - (old.claimedAt or 0)) < CLAIM_TIMEOUT then
				return nil -- another server is delivering it
			end
			old.claimedBy = game.JobId
			old.claimedAt = os.time()
			claimed = old
			return old
		end)
	end)
	if not ok then warn("[LiveOps] claim failed", key, err) end
	return claimed
end

-- Gives the claimed gift back to the queue and records why it failed (shown in the panel).
local function unclaim(key: string, why: string?)
	pcall(function()
		GiftStore:UpdateAsync(key, function(old)
			if old == nil then return nil end
			old.claimedBy = nil
			old.claimedAt = nil
			old.attempts = (old.attempts or 0) + 1
			old.lastError = why and string.sub(tostring(why), 1, 200) or nil
			old.lastTryAt = os.time()
			return old
		end)
	end)
end

local function deliverOne(player: Player, key: string)
	local gift = claim(key)
	if not gift then return end
	local okCall, res, reason = pcall(Handlers.GiveGift, player, gift)
	if okCall and res == true then
		pcall(function() GiftStore:RemoveAsync(key) end)
		Remote:FireClient(player, "gift", gift)
		print(("[LiveOps] delivered gift %s to %s"):format(key, player.Name))
	else
		local why = not okCall and ("GiveGift error: " .. tostring(res))
			or (reason or "GiveGift returned false (not handled for this gift type)")
		warn("[LiveOps] gift not delivered, will retry later:", key, why)
		unclaim(key, why)
	end
end

local function deliverGifts(player: Player, onlyKey: string?)
	local uid = player.UserId
	if delivering[uid] or editJobs[uid] then return end -- never add gifts while an edit is being written
	delivering[uid] = true
	if onlyKey then
		-- The panel's ping names the new key: read it directly (listing keys can lag behind).
		deliverOne(player, onlyKey)
	else
		local ok, pages = retry(function()
			return GiftStore:ListKeysAsync(tostring(uid) .. "_", 50)
		end)
		if ok and pages then
			while true do
				for _, info in ipairs(pages:GetCurrentPage()) do
					if not player.Parent then break end
					deliverOne(player, info.KeyName)
				end
				if pages.IsFinished or not player.Parent then break end
				local nextOk = pcall(function() pages:AdvanceToNextPageAsync() end)
				if not nextOk then break end
			end
		end
	end
	delivering[uid] = nil
end

---------------------------------------------------------------------------
-- Messages from the panel
---------------------------------------------------------------------------
local function onMessage(msg)
	local ok, data = pcall(HttpService.JSONDecode, HttpService, msg.Data)
	if not ok or type(data) ~= "table" then return end

	if data.type == "gift" then
		local p = Players:GetPlayerByUserId(tonumber(data.userId) or 0)
		local key = type(data.key) == "string" and string.match(data.key, "^%d+_[%w]+$") and data.key or nil
		if p then task.spawn(deliverGifts, p, key) end
	elseif data.type == "state" then
		task.spawn(loadState)
	elseif data.type == "announce" then
		local text = tostring(data.text or "")
		Handlers.OnAnnounce(text)
		Remote:FireAllClients("announce", text)
	elseif data.type == "playerData" or data.type == "reloadPlayer" then
		local p = Players:GetPlayerByUserId(tonumber(data.userId) or 0)
		if p then task.spawn(processEdit, p) end
	end
end

task.spawn(function()
	retry(function()
		return MessagingService:SubscribeAsync(TOPIC, onMessage)
	end, 5)
end)

---------------------------------------------------------------------------
-- Players
---------------------------------------------------------------------------
local function onPlayer(player: Player)
	if currentState then Remote:FireClient(player, "state", currentState) end
	-- Waiting data edit? Check right away (kicks them if their data is about to be rewritten).
	task.spawn(processEdit, player)
	-- Give your data system a moment to load the profile before handing out gifts.
	task.delay(Handlers.GiftDelaySeconds or 5, function()
		if player.Parent then deliverGifts(player) end
	end)
end
Players.PlayerAdded:Connect(onPlayer)
for _, p in ipairs(Players:GetPlayers()) do task.spawn(onPlayer, p) end
Players.PlayerRemoving:Connect(function(p) delivering[p.UserId] = nil end) -- editJobs stays until written

-- Clients ask for state when their UI loads.
Remote.OnServerEvent:Connect(function(player, kind)
	if kind == "getState" and currentState then Remote:FireClient(player, "state", currentState) end
end)

loadState()
-- Fallback in case a MessagingService ping is missed.
task.spawn(function()
	while true do
		task.wait(300)
		loadState()
		for _, p in ipairs(Players:GetPlayers()) do
			task.spawn(function()
				processEdit(p)
				if p.Parent then deliverGifts(p) end
			end)
		end
	end
end)