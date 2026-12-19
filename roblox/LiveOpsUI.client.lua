-- LiveOpsUI  (LocalScript → StarterPlayer/StarterPlayerScripts)
-- Shows: update countdown, sale banner, announcements and "you got a gift" popups.
-- Purely cosmetic – restyle freely.

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local Remote = ReplicatedStorage:WaitForChild("LiveOpsRemote") :: RemoteEvent
local player = Players.LocalPlayer

local gui = Instance.new("ScreenGui")
gui.Name = "LiveOpsUI"
gui.ResetOnSpawn = false
gui.IgnoreGuiInset = false
gui.Parent = player:WaitForChild("PlayerGui")

local function pill(name: string, y: number, color: Color3): TextLabel
	local l = Instance.new("TextLabel")
	l.Name = name
	l.AnchorPoint = Vector2.new(0.5, 0)
	l.Position = UDim2.new(0.5, 0, 0, y)
	l.Size = UDim2.fromOffset(0, 34)
	l.AutomaticSize = Enum.AutomaticSize.X
	l.BackgroundColor3 = color
	l.BackgroundTransparency = 0.15
	l.TextColor3 = Color3.new(1, 1, 1)
	l.Font = Enum.Font.GothamBold
	l.TextSize = 18
	l.Visible = false
	l.Parent = gui
	Instance.new("UICorner", l).CornerRadius = UDim.new(1, 0)
	local pad = Instance.new("UIPadding", l)
	pad.PaddingLeft = UDim.new(0, 16)
	pad.PaddingRight = UDim.new(0, 16)
	local stroke = Instance.new("UIStroke", l)
	stroke.Color = Color3.new(0, 0, 0)
	stroke.Transparency = 0.6
	stroke.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
	return l
end

local countdownLabel = pill("Countdown", 8, Color3.fromRGB(70, 85, 230))
local saleLabel = pill("Sale", 48, Color3.fromRGB(220, 60, 80))

-- Parse "2026-10-24T18:00:00.000Z" → unix seconds
local function parseIso(s: string?): number?
	if not s then return nil end
	local ok, dt = pcall(DateTime.fromIsoDate, s)
	return ok and dt and dt.UnixTimestamp or nil
end

local function fmtLeft(sec: number): string
	sec = math.max(0, math.floor(sec))
	local d = sec // 86400
	local h = (sec % 86400) // 3600
	local m = (sec % 3600) // 60
	local s = sec % 60
	if d > 0 then return ("%dd %02d:%02d:%02d"):format(d, h, m, s) end
	return ("%02d:%02d:%02d"):format(h, m, s)
end

local state: any = {}

Remote.OnClientEvent:Connect(function(kind, data)
	if kind == "state" then
		state = data or {}
	elseif kind == "announce" then
		local l = pill("Announce", 90, Color3.fromRGB(30, 30, 40))
		l.Text = "📢 " .. tostring(data)
		l.Visible = true
		task.delay(8, function() l:Destroy() end)
	elseif kind == "gift" then
		local l = pill("Gift", 130, Color3.fromRGB(40, 170, 110))
		l.Text = ("🎁 You received %dx %s %s!%s"):format(
			data.amount or 1, data.tier or "", data.item or "", (data.note and data.note ~= "") and ("  " .. data.note) or "")
		l.Visible = true
		l.TextTransparency = 1
		TweenService:Create(l, TweenInfo.new(0.3), { TextTransparency = 0 }):Play()
		task.delay(7, function() l:Destroy() end)
	end
end)
Remote:FireServer("getState")

-- Tick once a second
while true do
	local now = DateTime.now().UnixTimestamp

	local cd = state.countdown
	local target = cd and parseIso(cd.targetAt)
	if target then
		local left = target - now
		countdownLabel.Visible = true
		local title = (cd.title and cd.title ~= "") and cd.title or "UPDATE"
		countdownLabel.Text = left > 0 and ("⏳ %s in %s"):format(title, fmtLeft(left)) or ("🎉 %s IS LIVE!"):format(title)
	else
		countdownLabel.Visible = false
	end

	local sale = state.sales and state.sales[1]
	local ends = sale and parseIso(sale.endsAt)
	if sale and ends and ends > now then
		saleLabel.Visible = true
		saleLabel.Text = ("🔥 SALE -%d%% · ends in %s"):format(sale.discount or 0, fmtLeft(ends - now))
	else
		saleLabel.Visible = false
	end

	task.wait(1)
end
