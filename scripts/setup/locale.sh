# The launcher must work before Bun is installed.
locale_dir=$HOME/.gludens
locale_file=$locale_dir/locale

say() {
  if [ "$GLUDENS_SETUP_LANG" = zh ]; then printf '%s' "$1"; else printf '%s' "$2"; fi
}

save_language() (
  umask 077
  mkdir -p "$locale_dir"
  temp=$(mktemp "$locale_dir/locale.XXXXXXXX")
  trap 'rm -f "$temp"' EXIT
  printf '%s\n' "$GLUDENS_SETUP_LANG" > "$temp"
  mv -f "$temp" "$locale_file"
)

if [ "$#" -gt 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != --lang ] || { [ "$2" != en ] && [ "$2" != zh ]; }; then
    echo "Usage / 用法: $0 [--lang zh|en]" >&2
    exit 1
  fi
  GLUDENS_SETUP_LANG=$2
  save_language
else
  GLUDENS_SETUP_LANG=$(cat "$locale_file" 2>/dev/null || true)
  case "$GLUDENS_SETUP_LANG" in
    zh|en) ;;
    *)
      system_locale=${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}
      if [ -z "$system_locale" ]; then
        system_locale=$(defaults read -g AppleLocale 2>/dev/null || true)
      fi
      case "$system_locale" in
        zh*|ZH*) GLUDENS_SETUP_LANG=zh ;;
        *) GLUDENS_SETUP_LANG=en ;;
      esac
      ;;
  esac
fi
export GLUDENS_SETUP_LANG
