(function() {
  var fileInput    = document.getElementById('file');
  var logEl        = document.getElementById('log');
  var keepOpenEl   = document.getElementById('keepOpen');
  var runSelBtn    = document.getElementById('runSelected');
  var runAllBtn    = document.getElementById('runAll');
  var runActiveBtn = document.getElementById('runActive');
  var listEl       = document.getElementById('casesList');

  var configs = [];

  function log(msg) {
    console.log('[popup]', msg);
    if (logEl) { logEl.value += msg + '\n'; logEl.scrollTop = logEl.scrollHeight; }
  }

  function renderConfigs() {
    listEl.innerHTML = '';
    if (!configs.length) { listEl.textContent = '(no configs loaded)'; return; }
    // Deterministic ordering: prefer solo, single, twin then alphabetical
    var preferred = ['solo', 'single', 'twin'];
    configs.sort(function(a, b) {
      function rank(cfg) {
        var name = String(cfg.name || cfg._sourceFile || '').toLowerCase();
        for (var i = 0; i < preferred.length; i++) if (name.indexOf(preferred[i]) !== -1) return i;
        return preferred.length;
      }
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      return String((a.name || a._sourceFile || '')).localeCompare(String(b.name || b._sourceFile || ''));
    });
    configs.forEach(function(c, i) {
      var label = (c.name || c.url || ('config-' + i));
      var div = document.createElement('div');
      div.style.marginTop = '6px';
      div.innerHTML = '<label><input type="checkbox" data-idx="' + i + '" checked> ' + label + '</label>';
      listEl.appendChild(div);
    });
    log('Loaded ' + configs.length + ' config(s). Select and click Run.');
  }

  function getSelected() {
    return Array.from(listEl.querySelectorAll('input[type=checkbox]'))
      .filter(function(cb) { return cb.checked; })
      .map(function(cb) { return configs[Number(cb.dataset.idx)]; })
      .filter(Boolean);
  }

  // ---- Load bundled configs from configs/index.json ----
  function loadBundled() {
    var idxUrl = chrome.runtime.getURL('configs/index.json');
    log('Fetching bundled index: ' + idxUrl);
    fetch(idxUrl)
      .then(function(r) {
        if (!r.ok) { log('No bundled index found.'); return null; }
        return r.json();
      })
      .then(function(idx) {
        if (!idx) return;
        var files = Array.isArray(idx.files) ? idx.files : [];
        log('Index lists ' + files.length + ' file(s)');
        var promises = files.map(function(f) {
          return fetch(chrome.runtime.getURL('configs/' + f))
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(cfg) {
              if (cfg) { cfg._sourceFile = f; configs.push(cfg); log('  + ' + (cfg.name || f)); }
            })
            .catch(function(e) { log('  ! Error loading ' + f + ': ' + e.message); });
        });
        return Promise.all(promises);
      })
      .then(function() { if (configs.length) renderConfigs(); })
      .catch(function(e) { log('loadBundled error: ' + e.message); });
  }

  // ---- File input ----
  fileInput.addEventListener('change', function() {
    var f = fileInput.files[0];
    if (!f) return;
    f.text().then(function(txt) {
      var parsed = JSON.parse(txt);
      var pages = [];
      if (Array.isArray(parsed)) pages = parsed;
      else if (parsed && Array.isArray(parsed.pages)) pages = parsed.pages;
      else if (parsed && (parsed.url || parsed.name)) pages = [parsed];
      if (!pages.length) { log('No pages found in file.'); return; }
      configs = pages;
      renderConfigs();
    }).catch(function(e) { log('Parse error: ' + e.message); });
  });

  // ---- Tab helpers (used by both background-fallback and run-in-active-tab) ----
  function waitForTabCompletePop(tabId, timeoutMs) {
    return new Promise(function(resolve) {
      var done = false;
      var tid = setTimeout(function() { settle(null); }, timeoutMs || 60000);
      function settle(url) {
        if (done) return; done = true;
        clearTimeout(tid);
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve(url);
      }
      function onUpd(id, change, tab) {
        if (id !== tabId) return;
        if (change.status === 'complete') settle(tab && tab.url);
      }
      chrome.tabs.onUpdated.addListener(onUpd);
      setTimeout(function() {
        if (done) return;
        chrome.tabs.get(tabId, function(tab) {
          if (chrome.runtime.lastError || done) return;
          if (tab && tab.status === 'complete') settle(tab.url);
        });
      }, 300);
    });
  }

  function waitForNavPop(tabId, fromUrl, timeoutMs) {
    return new Promise(function(resolve) {
      var done = false, urlLeft = false;
      var tid = setTimeout(function() { settle({ timedOut: true }); }, timeoutMs || 90000);
      function settle(r) { if (done) return; done = true; clearTimeout(tid); chrome.tabs.onUpdated.removeListener(onUpd); resolve(r); }
      function onUpd(id, change, tab) {
        if (done || id !== tabId) return;
        var url = tab && tab.url;
        if (url && url !== fromUrl) urlLeft = true;
        if (change.status === 'loading' && url && url !== fromUrl) urlLeft = true;
        if (urlLeft && change.status === 'complete') settle({ url: url });
      }
      chrome.tabs.onUpdated.addListener(onUpd);
    });
  }

  function injectViaSend(tabId, actions, caseId) {
    return new Promise(function(resolve) {
      var settled = false;
      function viaScript() {
        if (settled) return; settled = true;
        chrome.scripting.executeScript({
          target: { tabId: tabId },
          func: function(acts, id) {
            window.postMessage({ source: 'autofill-bot-controller', command: 'fill', actions: acts, caseId: id }, '*');
          },
          args: [actions, caseId]
        }, function() {
          var e = chrome.runtime.lastError;
          if (e) log('executeScript error: ' + e.message);
          resolve({ ok: !e, via: 'executeScript' });
        });
      }
      try {
        chrome.tabs.sendMessage(tabId, { action: 'fill', fields: actions, caseId: caseId }, function(resp) {
          if (settled) return;
          var e = chrome.runtime.lastError;
          if (e) { viaScript(); } else { settled = true; resolve(resp || { ok: true, via: 'sendMessage' }); }
        });
      } catch(e) { viaScript(); }
    });
  }

  // ---- Run via background service worker ----
  function runViaBackground(pages, keepOpen) {
    return new Promise(function(resolve, reject) {
      chrome.runtime.sendMessage({ command: 'runConfig', config: pages, keepOpen: keepOpen }, function(resp) {
        var err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message)); else resolve(resp);
      });
    });
  }

  // ---- Fallback: run directly from popup (if background unreachable) ----
  function runDirect(pages, keepOpen) {
    var chain = Promise.resolve();
    pages.forEach(function(pageCfg) {
      chain = chain.then(function() {
        var name = pageCfg.name || pageCfg.url;
        // Support configs that use `actionList`.
        // Prefer passing the full group objects through when available so
        // `title`/`when` and other metadata are preserved for the content
        // script. Fall back to legacy `preActions`/`postActions`/`actions`.
        var preFields  = pageCfg.preActions || pageCfg.actions || [];
        var postFields = pageCfg.postActions || [];
        var groupsToInject = null;
        if (Array.isArray(pageCfg.actionList) && pageCfg.actionList.length) {
          // If the config uses actionList, prefer to inject the entire groups
          // (which include `title` and `when`) so the content script can
          // handle waiting and group execution. Only use legacy flattening
          // when actionList is not present or empty.
          groupsToInject = pageCfg.actionList.slice();
        } else if ((!preFields || !preFields.length) && Array.isArray(pageCfg.actionList) && pageCfg.actionList.length) {
          preFields = pageCfg.actionList[0] && pageCfg.actionList[0].actions ? pageCfg.actionList[0].actions.slice() : [];
          var rest = pageCfg.actionList.slice(1).map(function(g){ return Array.isArray(g.actions) ? g.actions : []; });
          postFields = postFields.concat([].concat.apply([], rest));
        }
        var tabId, initialUrl;
        log('[direct] Opening ' + name);
        return new Promise(function(res) { chrome.tabs.create({ url: pageCfg.url, active: true }, res); })
        .then(function(tab) { tabId = tab.id; return waitForTabCompletePop(tabId, 60000); })
        .then(function(url) {
          initialUrl = url;
          log('[direct] Page loaded: ' + initialUrl);
          // If groups are provided, inject them directly so their `when`
          // and `title` metadata are preserved and handled by the content
          // script. Otherwise inject legacy preFields.
          return injectViaSend(tabId, groupsToInject || preFields, name + (groupsToInject ? '-groups' : '-pre'));
        })
        .then(function(r) {
          log('[direct] pre-actions: ' + JSON.stringify(r));
          // If we injected groups initially, they will internally wait for
          // navigation/selectors as needed, so skip the post-inject logic.
          if (groupsToInject) return;
          if (!postFields.length) return;
          log('[direct] Waiting for navigation...');
          return waitForNavPop(tabId, initialUrl, 90000)
          .then(function(nav) {
            log('[direct] Navigation: ' + JSON.stringify(nav));
            if (nav.timedOut) { log('[direct] Nav timed out.'); return; }
            return new Promise(function(r) { setTimeout(r, 1000); })
            .then(function() { return injectViaSend(tabId, postFields, name + '-post'); })
            .then(function(r) { log('[direct] post-actions: ' + JSON.stringify(r)); });
          });
        })
        .then(function() {
          log('[direct] Done: ' + name);
          if (!keepOpen && tabId) { try { chrome.tabs.remove(tabId); } catch(e) {} }
        })
        .catch(function(e) { log('[direct] Error for ' + name + ': ' + e.message); });
      });
    });
    return chain;
  }

  // ---- Main run handler ----
  function runPages(pages) {
    if (!pages.length) { log('No pages selected.'); return; }
    var keepOpen = !!keepOpenEl.checked;
    log('--- Running ' + pages.length + ' page(s) ---');
    runViaBackground(pages, keepOpen)
      .then(function(resp) { log('Background done: ' + JSON.stringify(resp)); })
      .catch(function(e) {
        log('Background unavailable (' + e.message + '), running directly from popup...');
        runDirect(pages, keepOpen);
      });
  }

  // ---- Run in currently active tab (quick test) ----
  runActiveBtn.addEventListener('click', function() {
    var pages = getSelected();
    if (!pages.length) { log('No page selected.'); return; }
    var pageCfg = pages[0];
    var name = pageCfg.name || pageCfg.url;
    log('--- Run in active tab: ' + name + ' ---');
    chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
      if (!tabs || !tabs.length) { log('No active tab.'); return; }
      var tabId  = tabs[0].id;
      var tabUrl = tabs[0].url;
      var preFields  = pageCfg.preActions  || pageCfg.actions || [];
      var postFields = pageCfg.postActions || [];
      var groupsToInject = null;
      if (Array.isArray(pageCfg.actionList) && pageCfg.actionList.length) {
        groupsToInject = pageCfg.actionList.slice();
      } else if ((!preFields || !preFields.length) && Array.isArray(pageCfg.actionList) && pageCfg.actionList.length) {
        preFields = pageCfg.actionList[0] && pageCfg.actionList[0].actions ? pageCfg.actionList[0].actions.slice() : [];
        var rest = pageCfg.actionList.slice(1).map(function(g){ return Array.isArray(g.actions) ? g.actions : []; });
        postFields = postFields.concat([].concat.apply([], rest));
      }
      log('Injecting pre-actions...');
      injectViaSend(tabId, groupsToInject || preFields, name + (groupsToInject ? '-groups' : '-pre'))
      .then(function(r) {
        log('pre-actions: ' + JSON.stringify(r));
        if (groupsToInject) { log('Done (groups injected).'); return; }
        if (!postFields.length) { log('Done (no post-actions).'); return; }
        log('Waiting for navigation from active tab...');
        return waitForNavPop(tabId, tabUrl, 90000)
        .then(function(nav) {
          log('Navigation: ' + JSON.stringify(nav));
          if (nav.timedOut) { log('Nav timed out.'); return; }
          return new Promise(function(r) { setTimeout(r, 1000); })
          .then(function() {
            log('Injecting post-actions...');
            return injectViaSend(tabId, postFields, name + '-post');
          })
          .then(function(r) { log('post-actions: ' + JSON.stringify(r)); });
        });
      })
      .then(function() { log('Active tab run complete.'); })
      .catch(function(e) { log('Error: ' + e.message); });
    });
  });

  runSelBtn.addEventListener('click', function() { runPages(getSelected()); });
  runAllBtn.addEventListener('click', function() { runPages(configs.slice()); });

  // Auto-load bundled configs on open
  loadBundled();
})();
