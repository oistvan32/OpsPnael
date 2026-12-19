-- LiveOpsHandlers  (ModuleScript → ServerScriptService, next to LiveOpsBridge)
-- This is the ONLY file you need to adapt to your own game.

local Handlers = {}

-- Seconds to wait after a player joins before delivering queued gifts
-- (so your own data system has loaded their profile).
Handlers.GiftDelaySeconds = 5

-- Player data edits from the panel: an online player is kicked, then after this many seconds (time for
-- your game to save + release their data on leave) the edit is written into the data store.
-- Raise it if your save on leave is slow (retries, big data).
Handlers.EditSaveWaitSeconds = 12
-- Handlers.EditKickMessage = "An admin updated your data. Please rejoin in a few seconds."

--[[
	Called when a gift from the panel should be given.
	gift = {
		giftId = "a1b2c3", type = "Pet" | "Egg" | "Potion" | "Currency" | ...,
		item = "Apollo", tier = "Normal", amount = 1, note = "Thanks!", sentAt = "2026-10-24T18:00:00Z"
	}
	Return true when the item was REALLY given (it must end up in the data your game saves!).
	Return false, "reason" when it could not be given – the gift stays queued, is retried on the next
	join / every 5 min, and the reason is shown in the panel's gift list.

	Changing leaderstats only works if your game saves FROM leaderstats. If it saves a profile table,
	add the gift to that table instead (examples below).
]]
function Handlers.GiveGift(player: Player, gift): (boolean, string?)
	-- TODO: connect this to YOUR inventory / data system. Examples:
	--
	-- local Data = require(game.ServerScriptService.PlayerData)
	-- local profile = Data.Get(player)                          -- ProfileService: Profiles[player]
	-- if not profile then return false, "profile not loaded yet" end
	-- local d = profile.Data
	-- if gift.type == "Currency" then
	--     d[gift.item] = (d[gift.item] or 0) + gift.amount       -- e.g. d.Coins
	-- elseif gift.type == "Pet" then
	--     for i = 1, gift.amount do table.insert(d.Pets, { Name = gift.item, Tier = gift.tier }) end
	-- elseif gift.type == "Egg" then
	--     d.Eggs[gift.item] = (d.Eggs[gift.item] or 0) + gift.amount
	-- else
	--     return false, "unknown gift type " .. tostring(gift.type)
	-- end
	-- return true

	-- Default: currency into a leaderstats value with the same name as the item (e.g. "Coins").
	if gift.type == "Currency" then
		local ls = player:FindFirstChild("leaderstats")
		if not ls then return false, "player has no leaderstats folder" end
		local want = string.lower(tostring(gift.item))
		for _, stat in ipairs(ls:GetChildren()) do
			if string.lower(stat.Name) == want and (stat:IsA("IntValue") or stat:IsA("NumberValue")) then
				stat.Value += gift.amount
				return true
			end
		end
		return false, ("no leaderstats value named %q"):format(tostring(gift.item))
	end
	return false, ("GiveGift does not handle %q gifts yet – connect it in LiveOpsHandlers"):format(tostring(gift.type))
end

--[[
	OPTIONAL. Leave it commented out and edits from the panel work by kicking the player (safe default).
	If you implement it, edits are applied live without a kick: put `data` into the profile THIS server
	has loaded and return true; return false to fall back to the kick.
	data = the edited data (for ProfileService already the inner .Data table), rawValue = full entry.
]]
-- function Handlers.ApplyPlayerData(player: Player, data, rawValue): boolean
-- 	local profile = Profiles[player]
-- 	if not profile or not profile:IsActive() then return false end
-- 	profile.Data = data
-- 	profile:Reconcile()
-- 	return true
-- end

--[[
	Called whenever the live state changes (sale started/ended, countdown armed).
	state = {
		sales = { { id, discount = 50, endsAt = "ISO", productIds = {"123", ...} } },
		countdown = { targetAt = "ISO", title = "WORLD 3" } | nil
	}
	Developer product prices are already changed on Roblox; use this to e.g. show
	"-50%" badges in your shop or refresh cached prices (MarketplaceService:GetProductInfo).
]]
function Handlers.OnState(state)
	-- optional
end

-- Called for every announcement (the client UI already shows it).
function Handlers.OnAnnounce(text: string)
	-- optional
end

return Handlers