const $ = selector => document.querySelector(selector)
for (const el of document.querySelectorAll('[data-message]')) el.textContent = chrome.i18n.getMessage(el.dataset.message)
const request = type => chrome.runtime.sendMessage({ type })
let poll
function render(state) {
  clearTimeout(poll)
  $('#origin').textContent = state.origin || ''
  $('#status').textContent = state.message
  $('form').hidden = state.paired || state.connecting
  $('#disconnect').hidden = !state.paired
  $('#reconnect').hidden = !state.paired || state.connected || state.connecting
  if (state.connecting || state.connected) poll = setTimeout(async () => render(await request('status')), 1500)
}
$('form').onsubmit = async event => {
  event.preventDefault()
  $('#connect').disabled = true
  try {
    render(await chrome.runtime.sendMessage({ type: 'connect', code: $('#code').value.trim() }))
  } finally {
    $('#code').value = ''
    $('#connect').disabled = false
  }
}
$('#disconnect').onclick = async () => render(await request('disconnect'))
$('#reconnect').onclick = async () => render(await request('reconnect'))
render(await request('reconnect'))
