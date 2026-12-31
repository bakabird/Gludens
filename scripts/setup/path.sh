# Shared by setup and run. Do not modify the user's shell profile.
export PATH="$PATH:$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"

find_bun() {
  for candidate in "${LUDENS_BUN:-}" "$(command -v bun || true)" "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
    [ -x "$candidate" ] || continue
    if "$candidate" --version 2>/dev/null | awk -F. 'NR == 1 { ok = $1+0 > 1 || ($1 == 1 && $2+0 >= 4) } END { exit !ok }'; then
      export LUDENS_BUN="$candidate"
      export PATH="$(dirname "$candidate"):$PATH"
      return 0
    fi
  done
  return 1
}
