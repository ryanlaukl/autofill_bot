const fileInput = document.getElementById('file');
const logEl = document.getElementById('log');
const keepOpenEl = document.getElementById('keepOpen');
const runSelectedBtn = document.getElementById('runSelected');
const runAllBtn = document.getElementById('runAll');
const casesListEl = document.getElementById('casesList');

let loadedConfig = null;

function log(msg){
  logEl.value += msg + '\n';
  logEl.scrollTop = logEl.scrollHeight;
}

function renderCases(cfg) {
  loadedConfig = cfg;
  const cases = cfg.test_cases || cfg.testCases || [];
  if (!cases.length) {
    casesListEl.textContent = '(no test cases found)';
    return;
  }
  casesListEl.innerHTML = '';
  cases.forEach((c, i) => {
    const id = c.id || c.name || ('case-' + i);
    const div = document.createElement('div');
    div.style.marginTop = '6px';
    div.innerHTML = `<label><input type="checkbox" data-idx="${i}" checked /> ${id}</label>`;
    casesListEl.appendChild(div);
  });
}

fileInput.addEventListener('change', async () => {
  const f = fileInput.files[0];
  if (!f) { log('No file selected'); return; }
  try {
    const txt = await f.text();
    const cfg = JSON.parse(txt);
    log('Config parsed. Found ' + ((cfg.test_cases||cfg.testCases||[]).length) + ' cases.');
    renderCases(cfg);
  } catch (e) {
    log('Failed to read or parse file: ' + e.message);
  }
});

function sendConfigCases(casesToSend) {
  if (!casesToSend || !casesToSend.length) { log('No cases selected'); return; }
  const keepOpen = !!keepOpenEl.checked;
  const cfg = { test_cases: casesToSend, url: (loadedConfig && loadedConfig.url) || undefined };
  log('Sending ' + casesToSend.length + ' case(s) to background...');
  chrome.runtime.sendMessage({ command: 'runConfig', config: cfg, keepOpen }, (resp) => {
    if (chrome.runtime.lastError) {
      log('Error sending message: ' + chrome.runtime.lastError.message);
      return;
    }
    log('Background acknowledged: ' + JSON.stringify(resp));
    if (resp && resp.cases) {
      for (const c of resp.cases) {
        try {
          log('Case ' + c.id + ': ' + JSON.stringify(c.result));
          if (c.result && c.result.results) {
            for (const r of c.result.results) {
              log(' - field: ' + JSON.stringify(r.field) + ' => ' + JSON.stringify(r.result));
            }
          }
        } catch (e) { }
      }
    }
  });
}

runSelectedBtn.addEventListener('click', () => {
  if (!loadedConfig) { log('No config loaded'); return; }
  const cases = loadedConfig.test_cases || loadedConfig.testCases || [];
  const checks = Array.from(casesListEl.querySelectorAll('input[type=checkbox]'));
  const selected = checks.filter(ch => ch.checked).map(ch => cases[Number(ch.dataset.idx)]);
  sendConfigCases(selected);
});

runAllBtn.addEventListener('click', () => {
  if (!loadedConfig) { log('No config loaded'); return; }
  const cases = loadedConfig.test_cases || loadedConfig.testCases || [];
  sendConfigCases(cases);
});

