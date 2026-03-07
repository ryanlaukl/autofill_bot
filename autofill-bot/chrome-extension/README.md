# Chrome Autofill Bot Extension

This extension automates form filling for any webpage using a configuration file to define test cases and selectors for each action.

## Features
- Supports multiple test cases for any webpage
- Uses flexible selectors for reliable button clicks
- Easily customizable via config files

## Usage
1. Place your config file (e.g., simple_config.json) in the chrome-extension directory.
2. Run the extension in Chrome to autofill and submit forms on any webpage.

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

## Project Setup
- Unnecessary files and sensitive configs (config-prod.json, task.md) are excluded from version control.

## Initial Git Setup
1. Remove config-prod.json and task.md from the directory.
2. Initialize git and make the first commit.

## License
MIT License
