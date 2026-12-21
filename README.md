# falstad-mcp

MCP server that lets Claude build and run circuits in Paul Falstad's CircuitJS1 simulator
(GPL-2.0-or-later; `app/` is a build of https://github.com/pfalstad/circuitjs1, `ts/` port).
It serves `app/` on localhost and drives it in an Edge/Chrome window through Playwright
(set `FALSTAD_HEADLESS=1` to hide the window).
Needs Node 18+ and an installed Edge or Chrome (or set `FALSTAD_BROWSER_PATH`).

## Check it works
    npm install
    npm run selftest
Expected: open end peaks near 8.57 V at the line end, matched 120 ohm line near 4.29 V.

## Connect to Claude Desktop (claude_desktop_config.json)
    {
      "mcpServers": {
        "falstad": {
          "command": "node",
          "args": ["C:\\path\\to\\falstad-mcp\\server.js"]
        }
      }
    }

## Tools
build_transmission_line, load_circuit, run_simulation, read_node_voltage, export_circuit, screenshot.
load_circuit assembles the circuit part by part in the visible window.
Signals are read from labeled nodes (element 207), e.g. `vstart`, `vend`.

## Examples (`examples/`)
- `power-supply.txt`: bridge rectifier, zener + NPN regulator, switched load, scopes
- `stopwatch.txt`: 00-59 stopwatch on counters and 7-segment displays
- `stopwatch-555.txt`: the same from a single 5 V input, clocked at 10 Hz by a 555
- `button-pullup.txt`: button with and without a pull-up resistor, showing mains pickup

`open-falstad.bat` opens the bundled simulator in the default browser (needs Python).

## License
GPL-2.0-or-later, see `COPYING.txt`. CircuitJS1 is by Paul Falstad and contributors;
source of the bundled build: https://github.com/pfalstad/circuitjs1 (`ts/`).
