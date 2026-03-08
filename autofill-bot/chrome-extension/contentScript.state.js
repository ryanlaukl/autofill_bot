(function(){
  // Persistence and logging helpers for content script
  try {
    const raw = sessionStorage.getItem('autofill_completed_v1');
    window.__autofill_completed = raw ? JSON.parse(raw) : {};
  } catch (e) { window.__autofill_completed = {}; }
  try {
    const rawA = sessionStorage.getItem('autofill_completed_actions_v1');
    window.__autofill_completed_actions = rawA ? JSON.parse(rawA) : {};
  } catch (e) { window.__autofill_completed_actions = {}; }

  try { console.log('[AutofillBot] loaded persisted completed groups:', Object.keys(window.__autofill_completed||{}).length); } catch(e){}

  function sendLog(entry) {
    try { chrome.runtime.sendMessage({ command: 'appendLog', entry: Object.assign({ source: 'content', ts: Date.now() }, entry) }, function() {}); } catch (e) {}
  }

  function persistCompletedMaps() {
    try {
      chrome.runtime.sendMessage({ command: 'persistCompleted', key: 'autofill_completed_v1', data: window.__autofill_completed }, function() {});
      chrome.runtime.sendMessage({ command: 'persistCompleted', key: 'autofill_completed_actions_v1', data: window.__autofill_completed_actions }, function() {});
    } catch (e) {}
  }

  // Forward console messages to background for persistent logging
  try {
    (function() {
      const levels = ['log', 'info', 'warn', 'error'];
      levels.forEach(function(level) {
        const orig = console[level] && console[level].bind(console);
        console[level] = function() {
          try {
            const args = Array.from(arguments);
            const msg = args.map(a => { try { return (typeof a === 'string') ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(' ');
            try {
              chrome.runtime.sendMessage({ command: 'appendLog', entry: { level: level === 'log' ? 'info' : level, source: 'content', caseId: window.__autofill_currentCaseId || null, groupKey: window.__autofill_currentGroupKey || null, msg: msg } }, function(){});
            } catch (e) {}
          } catch (e) {}
          if (orig) try { orig.apply(console, arguments); } catch (e) {}
        };
      });
    })();
  } catch (e) { console.warn('[AutofillBot] failed to wrap console for forwarding', e); }

  // ensure URL hooks are active
  try { if (window.AutofillBot && window.AutofillBot.utils && window.AutofillBot.utils.hookUrlChange) window.AutofillBot.utils.hookUrlChange(); } catch (e) {}

  try { sendLog({ level: 'info', evt: 'loaded_completed', groups: Object.keys(window.__autofill_completed||{}).length, actions: Object.keys(window.__autofill_completed_actions||{}).length }); } catch (e) {}

  // expose state helpers
  try {
    window.AutofillBot = window.AutofillBot || {};
    window.AutofillBot.state = window.AutofillBot.state || {};
    window.AutofillBot.state.sendLog = sendLog;
    window.AutofillBot.state.persistCompletedMaps = persistCompletedMaps;
    window.AutofillBot.state.getCompletedGroups = function() { return window.__autofill_completed || {}; };
    window.AutofillBot.state.getCompletedActions = function() { return window.__autofill_completed_actions || {}; };
  } catch (e) {}
})();
