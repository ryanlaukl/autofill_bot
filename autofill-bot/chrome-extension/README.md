# Chrome Autofill Bot Extension

This extension automates form filling for any webpage using a configuration file to define test cases and selectors for each action.

## Features
- Supports multiple test cases for any webpage
- Uses flexible selectors for reliable button clicks
- Easily customizable via config files

## Usage
1. Place your config file (e.g., simple_config.json) in the chrome-extension directory.
2. Run the extension in Chrome to autofill and submit forms on any webpage.

### Notes about recent refactor
- The content-script helpers were moved into small modules to improve modularity:
	- `utils/content-utils.js` — helper utilities (waitForSelector, ensureClick, url hook)
	- `state/content-state.js` — persistence, logging, and console forwarding
- The main runtime remains `contentScript.js` and expects `window.AutofillBot.utils` and
	`window.AutofillBot.state` to be present (these modules export into that namespace).

## Supported Actions & Parameters

The config file is an array of page objects. Each page has:
- name: (string) Display name for the page
- url: (string) URL to open
- actions: (array) List of actions to perform on the page

### Actions

#### fill
- selector: CSS selector for the input/textarea/contentEditable element
- value: Value to fill

#### select
- selector: CSS selector for the select element
- value: Value to select

#### select_by_text
- selector: CSS selector for the select element
- value: Visible text to match

#### click
- selector: CSS selector or array of selectors for the element(s) to click

#### waitForSelector
- selector: CSS selector to wait for
- timeout: (optional) Timeout in ms

#### waitForUrlIncludes
- value: Substring to wait for in the URL
- timeout: (optional) Timeout in ms

#### choose_option (generic option selection)
- optionSelector: CSS selector for all candidate options
- clickSelector: CSS selector for the element to click within the option (e.g., radio, button)
- confirmSelector: CSS selector for the confirmation button (optional)
- scoringRules: Array of rules to prioritize options. Each rule:
	- selector: CSS selector relative to the option
	- attribute: (optional) Attribute to match
	- value: (optional) Value to match
	- priority: Integer score for this rule

Actions are executed in order. All selectors and rules must be provided in the config for full flexibility.

### Examples
Here are small config snippets showing common actions and combinations.

- Simple fill + submit:
```
{
	"title": "Contact form",
	"when": { "urlIncludes": "example.com/contact" },
	"actions": [
		{ "action": "waitForSelector", "selector": "form#contact" },
		{ "action": "fill", "selector": "input[name=fullname]", "value": "Jane Doe" },
		{ "action": "fill", "selector": "input[name=email]", "value": "jane@example.com" },
		{ "action": "click", "selector": "button[type=submit]" }
	]
}
```

- Choose option (seat selection) with scoringRules and confirm button:
```
{
	"title": "Choose seat",
	"when": { "urlIncludes": "CBDayTimeArriveSelRsvMyDiaPC" },
	"actions": [
		{
			"action": "choose_option",
			"optionSelector": "label.toggle-check-button-2, td.seat-facility-none.is-current",
			"clickSelector": "input[type=radio]",
			"confirmSelector": "button.decide-button",
			"scoringRules": [
				{ "selector": "img[alt=\"禁菸包廂\"]", "priority": 10 },
				{ "selector": "img[alt=\"有空位\"]", "priority": 1 }
			]
		}
	]
}
```

- Batch fill multiple fields (passenger info) then click agreement:
```
{
	"title": "Passenger Information Entry",
	"when": { "pageTitlePrefix": "Passenger Information Entry" },
	"actions": [
		{ "action": "batchFill", "fields": [
			{ "selector": "input[name=\"username1\"]", "value": "kin long" },
			{ "selector": "input[name=\"address\"]", "value": "ryan@example.com" },
			{ "selector": "input[name=\"authenticationno\"]", "value": "2134" }
		]},
		{ "action": "click", "selector": "input[data-activation-button-id=\"agreement-button\"], input[name=\"agreement\"]" },
		{ "action": "waitForEnabled", "selector": "button#agreement-button", "timeout": 30000 },
		{ "action": "click", "selector": "button#agreement-button" }
	]
}
```

## Project Setup
- Unnecessary files and sensitive configs (config-prod.json, task.md) are excluded from version control.

## Initial Git Setup
1. Remove config-prod.json and task.md from the directory.
2. Initialize git and make the first commit.

## How to reload and test the extension locally
1. Open `chrome://extensions` in Chrome and enable "Developer mode".
2. Click "Load unpacked" and select the `chrome-extension/` folder in this repo.
3. After making changes to scripts under `chrome-extension/`, click the reload icon for the extension.
4. Open the target page and use the popup or the controller script to start a run.

## Quick debug & manual tests
- To clear persisted completed actions/groups (so actions re-run), open the page console and run:
```
sessionStorage.removeItem('autofill_completed_actions_v1');
sessionStorage.removeItem('autofill_completed_v1');
delete window.__autofill_completed_actions; delete window.__autofill_completed;
```
- To trigger the Terms/Agreement sequence manually (useful when debugging):
```
window.postMessage({
	source: 'autofill-bot-controller',
	command: 'fill',
	caseId: 'manual-terms-test',
	actions: [
		{ action: 'waitForSelector', selector: 'input[data-activation-button-id="agreement-button"], input[name="agreement"]', timeout: 10000 },
		{ action: 'click', selector: 'input[data-activation-button-id="agreement-button"], input[name="agreement"]' },
		{ action: 'waitForEnabled', selector: 'button#agreement-button', timeout: 30000 },
		{ action: 'click', selector: 'button#agreement-button' }
	]
}, '*');
```

## Troubleshooting
- If the extension logs show `action skipped (already completed)`, clear persisted state (see above) or use a unique `caseId` when sending manual messages.
- If `waitForEnabled` times out, verify the page enables the button after the checkbox is clicked (use the console test script in this repo or the manual `postMessage` above). Consider increasing `timeout` in the config.


## License
MIT License
