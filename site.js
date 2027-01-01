const $ = selector => document.querySelector(selector)
const zh = document.documentElement.lang === 'zh-CN'
const folder = zh ? 'zh' : 'en'
const repo = 'https://github.com/bakabird/Gludens'
if (zh) {
  document.title = 'Gludens — AI 游戏试玩与录像'
  document.querySelectorAll('[data-zh]').forEach(el => el.textContent = el.dataset.zh)
  $('#language').hreflang = 'en'
  $('#readme').href = repo + '/blob/dev/README.zh.md'
  $('#guide').href = repo + '/blob/dev/docs/zh/setup.md'
  $('#poster').src = './poster-zh.jpg'
  for (const [selector, label] of Object.entries({
    '#close':'关闭', '#menu':'菜单', '.down':'往下查看', '.preview':'播放演示', '#game':'选择游戏'
  })) $(selector).setAttribute('aria-label',label)
}
$('#language').href = '?lang=' + (zh ? 'en' : 'zh') + location.hash
window.addEventListener('hashchange', () => { $('#language').hash = location.hash })

const menu = $('#menu')
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open))
  $('#links').classList.toggle('open', open)
}
document.addEventListener('click', e => {
  setMenu(menu.contains(e.target) && menu.getAttribute('aria-expanded') === 'false')
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') setMenu(false)
})

const player = $('#player')
const video = $('video')
document.querySelectorAll('.watch').forEach(button => button.onclick = () => {
  if (!video.getAttribute('src')) video.src = './demo-' + folder + '.mp4'
  player.showModal()
  video.play().catch(() => { /* Native player controls remain available. */ })
})
$('#close').onclick = () => player.close()
player.onclick = e => { if (e.target === player) player.close() }
player.onclose = () => video.pause()

// Full and compact durations in seconds from the same recorded run.
const games = [
  ['Backpack Hero', 630, 316, 'thejaspel.itch.io/backpack-hero'],
  ['Sort the Court!', 300, 107, 'graebor.itch.io/sort-the-court'],
  ['The Final Earth 2', 420, 239, 'flori9.itch.io/the-final-earth-2'],
  ['TRACE', 240, 111, 'colorbomb.itch.io/trace'],
  ['Duplicators', 210, 95, 'competor.itch.io/duplicators'],
  ['Deepest Sword', 210, 132, 'cosmicadventuresquad.itch.io/deepest-sword']
]
const duration = seconds => [Math.floor(seconds/60),seconds%60].map(v => String(v).padStart(2,'0')).join(':')
games.forEach(([name],index) => $('#game').add(new Option(name,index)))
function compare() {
  const [name,full,compact,path] = games[$('#game').value]
  $('#full').textContent = duration(full)
  $('#compact').textContent = duration(compact)
  $('#short-bar').style.width = (100*compact/full) + '%'
  $('#game-link').href = 'https://' + path
  $('#game-link').textContent = name + ' ↗'
  $('#saved').textContent = (zh ? '节省 ' : 'Time saved ') + duration(full-compact)
}
$('#game').onchange = compare
compare()

const copy = $('#copy')
const copyLabel = copy.textContent
let timer
function platform(windows) {
  $('#mac').setAttribute('aria-pressed', String(!windows))
  $('#win').setAttribute('aria-pressed', String(windows))
  $('#commands').textContent = ['git clone ' + repo, 'cd Gludens', windows ? '.\\setup.cmd' : './setup'].join('\n')
  $('#launch').textContent = windows ? '.\\run.cmd' : './run'
  copy.textContent = copyLabel
}
$('#mac').onclick = () => platform(false)
$('#win').onclick = () => platform(true)
platform(navigator.platform.startsWith('Win'))
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#commands').textContent)
    copy.textContent = zh ? '已复制' : 'Copied!'
  } catch {
    const selection = window.getSelection()
    selection.selectAllChildren($('#commands'))
    copy.textContent = navigator.platform.startsWith('Mac') ? '⌘C' : 'Ctrl+C'
  }
  clearTimeout(timer)
  timer = setTimeout(() => { copy.textContent = copyLabel }, 2200)
}
