const $ = selector => document.querySelector(selector)
for (const el of document.querySelectorAll('[data-message]')) el.textContent = chrome.i18n.getMessage(el.dataset.message)
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
const origin = /^https?:\/\//.test(tab?.url) && !tab.incognito ? new URL(tab.url).origin : null
const request = type => chrome.runtime.sendMessage({ type })
function render(state) {
  $('#origin').textContent = state.origin || origin || ''
  $('#status').textContent = state.message || (!origin ? chrome.i18n.getMessage('unsupported') : '')
  $('form').hidden = !!state.origin || !origin
  $('#disconnect').hidden = !state.origin
}
$('form').onsubmit = async event => {
  event.preventDefault()
  $('#connect').disabled = true
  try {
    render(await chrome.runtime.sendMessage({ type: 'connect', tabId: tab.id, origin, code: $('#code').value.trim() }))
  } finally {
    $('#code').value = ''
    $('#connect').disabled = false
  }
}
$('#disconnect').onclick = async () => render(await request('disconnect'))
render(await request('status'))
