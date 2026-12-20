-- iTerm2 GlobalKeyMap
rex.bind("shift+cmd+left", "client.tab.move", { direction = "backward" })
rex.bind("shift+cmd+right", "client.tab.move", { direction = "forward" })
rex.bind("cmd+right", "pane.focus_next")
rex.bind("cmd+left", "pane.focus_previous")
rex.bind("shift+enter", "pane.send_key", { key = "ctrl+j" })

require("rexboard")
