Autofill Bot — Node Playwright + Chrome Extension

This repository now prioritizes a Node.js Playwright example for automated runs and a Chrome extension for manual/browser-driven flows.

Quick start — Node (recommended for development)

1. Install Node.js (16+).
2. From `autofill-bot/playwright-node`:

```powershell
cd playwright-node
npm install
npx playwright install
node fill-three-tabs.js
```

This launches a visible Chromium, opens three tabs, navigates to the JR-West route-search page, fills fields according to the example `TEST_CASES`, and saves screenshots into `artifacts/`.

Chrome extension (manual/browser-driven)

1. Open `chrome://extensions` in Chrome/Edge and enable Developer mode.
2. Click "Load unpacked" and select `autofill-bot/chrome-extension`.
3. Click the extension toolbar button to open three tabs and run the configured fills.

Notes
- The extension runs inside the user's browser and relies on accurate selectors matching the live page DOM.
- The Node Playwright script is the recommended development path for selector discovery, debugging, and CI automation.
- All original Python sources are archived under `autofill-bot/python-archive/` in case you want to reference or port logic.

Next steps
- I can discover and verify live selectors against the target site and wire them into both the extension config and the Playwright script.
- I can add a simple options page to the extension so you can edit `test_cases` without changing code.

Local testing — Chrome extension

1. Open `chrome://extensions` in Chrome/Edge and enable Developer mode.
2. Click "Load unpacked" and select the `autofill-bot/chrome-extension` folder.
3. Click the extension icon — the popup will let you upload a JSON config file and run sequential fills. Example config file:

```json
{
	"url": "https://www.westjr.co.jp/travel-information/tc/tickets-passes/route-search/",
	"test_cases": [
		{ "name": "solo", "fields": [ { "action": "fill", "selector": "input[name=\"inputDate\"]", "value": "2026-04-07" }, { "action": "fill", "selector": "input[name=\"inputTime\"]", "value": "18:00" }, { "action": "fill", "selector": "input[name=\"inputDepartStName\"]", "value": "東京" }, { "action": "fill", "selector": "input[name=\"inputArriveStName\"]", "value": "高松" }, { "action": "click", "selector": "#opt-seto-solo" } ] }
	]
}
```

4. The extension will open the first tab, run the fills, then (unless you checked "Keep tabs open") close the tab and proceed to the next case.

Local testing — Node Playwright

1. Install Node and go to `autofill-bot/playwright-node`:

```powershell
cd autofill-bot\playwright-node
npm install
npx playwright install
node fill-three-tabs.js
```

2. Edit `playwright-node/fill-three-tabs.js` `TEST_CASES` to match selectors discovered on the live site.

If you want, I can now (with your permission) fetch the live page to discover the exact selectors and wire them into both the extension and the Playwright script.

