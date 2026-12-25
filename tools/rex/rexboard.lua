-- dotagents 사본: vanducng/rexboard examples/rex/rexboard.lua (MIT). 바꾼 곳은 'dotagents:' 주석과 Cmd+. 토글이다.
-- The rexboard popup on a key, from any pane: copy this file next to Rex's init.lua and add
-- `require("rexboard")` there (see examples/README.md), then `rex config reload`.
--
-- ctrl+x then f opens `rexboard board --once` in a floating layer over the window you are in. The layer
-- closes when the board exits (a jump, `q`, `esc`); an error it printed waits for enter. Over a zoomed
-- pane the popup is the same size, and the pane is zoomed again when you close it without jumping.
--
-- The layer runs on the host that owns the pane. On a pane of another Rex host the popup shows that
-- host's rexboard, with its own config, favorites and board.json. For one board everywhere, run
-- rexboard on that host too, or wrap the command (an ssh to the host you keep the board on): your setup.
--
-- To pick another key, change KEY. Spelled `ctrl+[KeyX]>[KeyF]` it is the physical X then F key, whatever
-- the layout. If rexboard is not on the PATH of Rex's server, give BIN its full path.

local KEY = "ctrl+[KeyX]>[KeyF]"
-- dotagents: install.sh 가 포크를 ~/.local/bin 에 둔다. 예전에 brew 로 깐 원본보다 먼저 본다
local BIN = "rexboard"
for _, path in ipairs({ (os.getenv("HOME") or "") .. "/.local/bin/rexboard", "/opt/homebrew/bin/rexboard", "/usr/local/bin/rexboard" }) do
  local f = io.open(path, "r")
  if f then
    f:close()
    BIN = path
    break
  end
end
-- dotagents: 원격 pane 에서 띄운 보드의 enter 는 원격 기기의 Rex 앱 창을 옮긴다. 그래서 원격에서는 ssh 로 이 기기의 rexboard 를 띄운다.
local HOME_HOST, HOME_SSH = "", ""
do
  local h = rex.exec{ "hostname", "-s" }
  if h and h.ok then HOME_HOST = (h.stdout:gsub("%s+$", "")) end
  for _, ts in ipairs({ "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale" }) do
    local f = io.open(ts, "r")
    if f then f:close() end
    local r = f and rex.exec{ ts, "status", "--self", "--peers=false", "--json" }
    local dns = r and r.ok and r.stdout:match([["DNSName":%s*"([^"]+)"]])
    if dns then
      HOME_SSH = (os.getenv("USER") or "") .. "@" .. dns:gsub("%.$", "")
      break
    end
  end
end
local BOUNDS = { 0.08, 0.08, 0.84, 0.84 } -- x, y, width, height: a share of the window

-- Each variant is the flags `rexboard board --once` opens with (docs/tui.md, Popup). A flag wins for
-- that run and is not saved. Add one here, then bind it below with { variant = "name" }.
local VARIANTS = {
  -- dotagents: 워커 세션(delegates, q-workers)을 가린다. 보드에서 f+ 를 누르면 전부 보인다.
  main = { "--keep", "session=main" },
  all = {},
  marked = { "--status", "marked" }, -- favorites (*) and rows a [[mark]] rule marks
  sessions = { "--view", "session" },
  api = { "--keep", "session=api" }, -- named groups, as + and f+ keep them: a session label of yours, or label@host
}

-- Runs the board; shows what it printed on stderr until enter; re-zooms $2 unless the board jumped.
-- $0 is a name, $1 the session, $2 the block to zoom again (empty when none), the rest the command.
-- Rex sets REX_BIN_DIR to the folder of its own rex, which is the copy that matches the server
-- even when PATH has none; without it, rex is looked up on PATH.
local RUN = [==[
sid=$1 zoomed=$2 home=$3 home_ssh=$4
shift 4
if [ -n "$home_ssh" ] && [ "$(hostname -s)" != "$home" ]; then
  # LogLevel=ERROR: ssh 는 잘 끝나도 "Shared connection to … closed." 를 찍고, 그러면 아래에서 오류로 보고 창이 남는다.
  set -- ssh -t -o LogLevel=ERROR -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new \
    -o ControlMaster=auto -o "ControlPath=$HOME/.ssh/rexboard-%C" -o ControlPersist=10m "$home_ssh" "$@"
fi
err=$(mktemp)
"$@" 2>"$err"
code=$?
if [ -s "$err" ]; then
  cat "$err"
  printf '\npress enter to close '
  read -r _
fi
rm -f "$err"
if [ "$code" != 0 ] && [ -n "$zoomed" ]; then
  "${REX_BIN_DIR:+$REX_BIN_DIR/}rex" api call -s "$sid" session.zoom_block "{\"block_id\":\"$zoomed\",\"zoom\":true}" >/dev/null 2>&1
fi
]==]

local function window_of(view, block_id)
  for _, window in ipairs(view.windows or {}) do
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.block_id == block_id then
          return window
        end
      end
    end
  end
end

rex.action{
  name = "rexboard",
  title = "rexboard popup",
  args = { variant = "string?" },
  run = function(ctx, args)
    local flags = VARIANTS[args.variant or "main"]
    if flags == nil then
      error("rexboard: no variant named " .. tostring(args.variant), 0)
    end
    local view, err = rex.session.view{}
    if view == nil then
      error(err, 0)
    end
    -- 이미 떠 있는 rexboard 창이 있으면 새로 띄우지 않고 닫는다. 같은 키를 두 번 누르면 창이 겹쳐 쌓였다.
    local closed = false
    for _, w in ipairs(view.windows or {}) do
      for _, layer in ipairs(w.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.label == "rexboard" then
            rex.session.close_layer{ layer_id = layer.layer_id }
            closed = true
          end
        end
      end
    end
    if closed then
      return
    end
    local window = window_of(view, ctx.block_id)
    if window == nil then
      error("rexboard: the pane is in no window", 0)
    end
    local zoomed = window.zoomed_block_id
    if type(zoomed) ~= "string" then
      zoomed = ""
    end
    local command = { "sh", "-c", RUN, "rexboard", view.session_id, zoomed, HOME_HOST, HOME_SSH, BIN, "board", "--once" }
    for _, flag in ipairs(flags) do
      command[#command + 1] = flag
    end
    local made, failed = rex.session.new_layer{
      window_id = window.window_id,
      bounds = BOUNDS,
      focus = true,
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell",
        options = { command = command, shell = "none" },
      },
    }
    if failed ~= nil then
      error(failed, 0)
    end
    rex.session.set_block_label{ block_id = made.block_ids[1], label = "rexboard" }
  end,
}

rex.bind(KEY, "rexboard")
rex.bind("cmd+.", "rexboard")
-- One more key per variant: uncomment the ones you want, and change the second key of each.
-- rex.bind("ctrl+[KeyX]>[KeyM]", "rexboard", { variant = "marked" })
-- rex.bind("ctrl+[KeyX]>[KeyV]", "rexboard", { variant = "sessions" })
-- rex.bind("ctrl+[KeyX]>[KeyA]", "rexboard", { variant = "api" })
