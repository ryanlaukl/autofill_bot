# Chrome Autofill Bot Extension

This extension automates form filling for any webpage using a configuration file to define test cases and selectors for each action.

## Features
- Supports multiple test cases for any webpage
- Uses flexible selectors for reliable button clicks
- Easily customizable via config files

## Usage
1. Place your config file (e.g., simple_config.json) in the chrome-extension directory.
2. Run the extension in Chrome to autofill and submit forms on any webpage.

## Configuration Example
See simple_config.json for a minimal working config. All webpage-specific selectors, actions, and logic must be defined in your config file. The extension itself contains no site-specific code.

## Project Setup
- Unnecessary files and sensitive configs (config-prod.json, task.md) are excluded from version control.

## Initial Git Setup
1. Remove config-prod.json and task.md from the directory.
2. Initialize git and make the first commit.

## License
MIT License
