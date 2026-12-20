#!/usr/bin/env bash
# install.sh - install the minimax-media agent skill into one or more coding agents.
#
# Usage:
#   ./install.sh                       # install for every agent detected on this machine
#   ./install.sh --agent claude-code   # one agent (repeatable)
#   ./install.sh --agents claude-code,pi,codex
#   ./install.sh --all                 # every supported agent
#   ./install.sh --project             # project scope (./.agents/skills, .claude/skills, ...)
#   ./install.sh --copy                # copy files instead of symlinking
#   ./install.sh --uninstall           # remove the skill again
#   ./install.sh --list                # show agents, paths and detection status
#
# Supported: Claude Code, pi, Codex, Cursor, OpenCode, Gemini CLI, GitHub Copilot,
# Amp, Windsurf, Cline, Qwen Code, Crush, Goose, Droid, Kiro CLI, Zed, Kilo Code,
# MiniMax Code. Symlinks are the default so `git pull` updates every host at once.
set -euo pipefail

SKILL_NAME="minimax-media"
REPO_URL="${MINIMAX_SKILL_REPO:-https://github.com/chenjunqian/minimax-media-skill.git}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CLONE_DIR="$DATA_HOME/minimax-media-skill"
MARKER=".minimax-media-install"

ALL_AGENTS="claude-code pi codex cursor opencode gemini-cli github-copilot amp windsurf cline qwen-code crush goose droid kiro-cli zed kilo minimax-code"

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
info() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Install the minimax-media skill (MiniMax image/video generation) for coding agents.

Usage: ./install.sh [options]

Options:
  -a, --agent NAME       Install for NAME; repeatable. Aliases are accepted
                         (claude, claude-code, pi, codex, cursor, opencode,
                         gemini, copilot, amp, windsurf, cline, qwen, crush,
                         goose, droid, kiro, zed, kilo, minimax).
      --agents LIST      Comma-separated agent names.
      --all              Install for every supported agent (not just detected ones).
  -p, --project         Install into the current project instead of user-wide.
      --project-dir DIR  Project root to use with --project (default: $PWD).
  -c, --copy            Copy the skill files instead of symlinking the repo.
      --link             Symlink the repo (default).
  -f, --force           Replace an existing installation / remove on uninstall.
  -u, --uninstall       Remove the skill from the selected agents.
  -n, --dry-run         Print what would happen, change nothing.
  -l, --list            List supported agents, their paths and detection status.
  -h, --help            Show this help.

With no --agent/--all, the installer targets every agent it detects.
  MINIMAX_SKILL_REPO    Override the git URL used when the installer is run
                        without the skill files next to it (curl | bash).
EOF
}

to_lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

canonical_agent() {
  case "$(to_lower "$1")" in
    claude|claude-code|cc)             echo claude-code ;;
    pi)                                echo pi ;;
    codex|openai-codex)                echo codex ;;
    cursor|cursor-agent)               echo cursor ;;
    opencode|oc)                       echo opencode ;;
    gemini|gemini-cli)                 echo gemini-cli ;;
    copilot|github-copilot|gh-copilot) echo github-copilot ;;
    amp|sourcegraph-amp)               echo amp ;;
    windsurf|codeium)                  echo windsurf ;;
    cline)                             echo cline ;;
    qwen|qwen-code)                    echo qwen-code ;;
    crush|charm-crush)                 echo crush ;;
    goose)                             echo goose ;;
    droid|factory)                     echo droid ;;
    kiro|kiro-cli)                     echo kiro-cli ;;
    zed|zed-editor)                    echo zed ;;
    kilo|kilo-code)                    echo kilo ;;
    minimax|minimax-code)              echo minimax-code ;;
    *) return 1 ;;
  esac
}

agent_global_dir() {
  case "$1" in
    claude-code)    printf '%s\n' "$HOME/.claude/skills" ;;
    pi)             printf '%s\n' "$HOME/.pi/agent/skills" ;;
    codex|cline|zed) printf '%s\n' "$HOME/.agents/skills" ;;
    cursor)         printf '%s\n' "$HOME/.cursor/skills" ;;
    opencode)       printf '%s\n' "$HOME/.config/opencode/skills" ;;
    gemini-cli)     printf '%s\n' "$HOME/.gemini/skills" ;;
    github-copilot) printf '%s\n' "$HOME/.copilot/skills" ;;
    amp)            printf '%s\n' "$HOME/.config/agents/skills" ;;
    windsurf)       printf '%s\n' "$HOME/.codeium/windsurf/skills" ;;
    qwen-code)      printf '%s\n' "$HOME/.qwen/skills" ;;
    crush)          printf '%s\n' "$HOME/.config/crush/skills" ;;
    goose)          printf '%s\n' "$HOME/.config/goose/skills" ;;
    droid)          printf '%s\n' "$HOME/.factory/skills" ;;
    kiro-cli)       printf '%s\n' "$HOME/.kiro/skills" ;;
    kilo)           printf '%s\n' "$HOME/.kilo/skills" ;;
    minimax-code)   printf '%s\n' "$HOME/.minimax/skills" ;;
  esac
}

agent_project_dir() {
  case "$1" in
    claude-code)  printf '%s\n' ".claude/skills" ;;
    opencode)     printf '%s\n' ".opencode/skills" ;;
    windsurf)     printf '%s\n' ".windsurf/skills" ;;
    crush)        printf '%s\n' ".crush/skills" ;;
    goose)        printf '%s\n' ".goose/skills" ;;
    qwen-code)    printf '%s\n' ".qwen/skills" ;;
    kiro-cli)     printf '%s\n' ".kiro/skills" ;;
    *)            printf '%s\n' ".agents/skills" ;;
  esac
}

agent_config_dir() {
  case "$1" in
    claude-code)    printf '%s\n' "$HOME/.claude" ;;
    pi)             printf '%s\n' "$HOME/.pi" ;;
    codex)          printf '%s\n' "$HOME/.codex" ;;
    cursor)         printf '%s\n' "$HOME/.cursor" ;;
    opencode)       printf '%s\n' "$HOME/.config/opencode" ;;
    gemini-cli)     printf '%s\n' "$HOME/.gemini" ;;
    github-copilot) printf '%s\n' "$HOME/.copilot" ;;
    amp)            printf '%s\n' "$HOME/.config/amp" ;;
    windsurf)       printf '%s\n' "$HOME/.codeium/windsurf" ;;
    cline)          printf '%s\n' "$HOME/.cline" ;;
    qwen-code)      printf '%s\n' "$HOME/.qwen" ;;
    crush)          printf '%s\n' "$HOME/.config/crush" ;;
    goose)          printf '%s\n' "$HOME/.config/goose" ;;
    droid)          printf '%s\n' "$HOME/.factory" ;;
    kiro-cli)       printf '%s\n' "$HOME/.kiro" ;;
    zed)            printf '%s\n' "$HOME/.zed" ;;
    kilo)           printf '%s\n' "$HOME/.kilo" ;;
    minimax-code)   printf '%s\n' "$HOME/.minimax" ;;
  esac
}

agent_bins() {
  case "$1" in
    claude-code)    echo "claude" ;;
    pi)             echo "pi" ;;
    codex)          echo "codex" ;;
    cursor)         echo "cursor-agent cursor" ;;
    opencode)       echo "opencode" ;;
    gemini-cli)     echo "gemini" ;;
    github-copilot) echo "copilot gh" ;;
    amp)            echo "amp" ;;
    windsurf)       echo "windsurf" ;;
    cline)          echo "cline" ;;
    qwen-code)      echo "qwen" ;;
    crush)          echo "crush" ;;
    goose)          echo "goose" ;;
    droid)          echo "droid" ;;
    kiro-cli)       echo "kiro-cli kiro" ;;
    zed)            echo "zed" ;;
    kilo)           echo "kilo kilocode" ;;
    minimax-code)   echo "minimax mmx" ;;
  esac
}

agent_detected() {
  local agent="$1" cfg dir bin found
  cfg=$(agent_config_dir "$agent")
  [ -n "$cfg" ] && [ -d "$cfg" ] && return 0
  # Amp keeps config in ~/.config/amp but skills in ~/.config/agents
  [ "$agent" = "amp" ] && [ -d "$HOME/.config/agents" ] && return 0
  for bin in $(agent_bins "$agent"); do
    if command -v "$bin" >/dev/null 2>&1; then return 0; fi
  done
  return 1
}

resolve_path() { # portable `readlink -f`
  local p="$1" d
  while [ -L "$p" ]; do
    d=$(dirname "$p")
    p=$(readlink "$p")
    case "$p" in /*) ;; *) p="$d/$p" ;; esac
  done
  d=$(cd -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || return 1
  printf '%s/%s\n' "$d" "$(basename -- "$p")"
}

# ---------------------------------------------------------------------------
# source resolution
# ---------------------------------------------------------------------------
find_source() {
  local here
  here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd -P) || here="$PWD"
  if [ -f "$here/SKILL.md" ] && [ -d "$here/scripts" ]; then
    SRC="$here"; return
  fi
  if [ -f "$PWD/SKILL.md" ] && [ -d "$PWD/scripts" ]; then
    SRC=$(cd -- "$PWD" && pwd -P); return
  fi
  command -v git >/dev/null 2>&1 || die "git is required to fetch the skill from $REPO_URL"
  info "Skill files not found locally; fetching $REPO_URL"
  if [ -d "$CLONE_DIR/.git" ]; then
    git -C "$CLONE_DIR" pull --ff-only --quiet
  else
    mkdir -p "$(dirname -- "$CLONE_DIR")"
    git clone --depth 1 --quiet "$REPO_URL" "$CLONE_DIR"
  fi
  [ -f "$CLONE_DIR/SKILL.md" ] || die "clone at $CLONE_DIR has no SKILL.md"
  SRC="$CLONE_DIR"
}

check_source() {
  [ -f "$SRC/SKILL.md" ] || die "no SKILL.md in $SRC"
  [ -d "$SRC/scripts" ] || die "no scripts/ directory in $SRC"
  local declared
  declared=$(sed -n 's/^name:[[:space:]]*//p' "$SRC/SKILL.md" | head -n 1 | tr -d '"'"'")
  [ "$declared" = "$SKILL_NAME" ] || warn "SKILL.md declares name '$declared' (expected '$SKILL_NAME')"
}

# ---------------------------------------------------------------------------
# actions
# ---------------------------------------------------------------------------
list_agents() {
  printf '%-16s %-9s %s\n' "AGENT" "DETECTED" "USER-WIDE SKILLS DIRECTORY"
  printf '%-16s %-9s %s\n' "-----" "--------" "---------------------------"
  local agent
  for agent in $ALL_AGENTS; do
    if agent_detected "$agent"; then
      printf '%-16s %-9s %s\n' "$agent" "yes" "$(agent_global_dir "$agent")"
    else
      printf '%-16s %-9s %s\n' "$agent" "no" "$(agent_global_dir "$agent")"
    fi
  done
  echo
  echo "Project paths are usually .agents/skills/ (Claude Code: .claude/skills/, OpenCode: .opencode/skills/)."
}

copy_skill() {
  local target="$1"
  mkdir -p "$target"
  ( cd "$SRC" && tar -cf - \
      --exclude ./.git \
      --exclude ./__pycache__ \
      --exclude '*/__pycache__' \
      --exclude '*.pyc' \
      --exclude ./output \
      --exclude ./out \
      --exclude ./.venv \
      . ) | ( cd "$target" && tar -xf - )
  printf 'copied from %s on %s\n' "$SRC" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$target/$MARKER"
}

install_to() {
  local root="$1" target current
  target="$root/$SKILL_NAME"

  if [ -L "$target" ]; then
    current=$(resolve_path "$target" || true)
    if [ "$current" = "$SRC" ] && [ "$COPY" -eq 0 ]; then
      info "  = $target (already installed)"
      INSTALLED="$INSTALLED$target"$'\n'
      return 0
    fi
    if [ "$FORCE" -ne 1 ]; then
      warn "$target exists and points to ${current:-?} (use --force to replace)"
      return 0
    fi
    do_remove "$target"
  elif [ -e "$target" ]; then
    if [ "$FORCE" -ne 1 ]; then
      warn "$target already exists (use --force to replace)"
      return 0
    fi
    do_remove "$target"
  fi

  info "  + $target"
  CHANGED=1
  [ "$DRY_RUN" -eq 1 ] && { INSTALLED="$INSTALLED$target"$'\n'; return 0; }

  mkdir -p "$root"
  if [ "$COPY" -eq 1 ]; then
    copy_skill "$target"
  else
    ln -s "$SRC" "$target"
  fi
  INSTALLED="$INSTALLED$target"$'\n'
}

do_remove() { # remove a path created by this installer
  local target="$1"
  if [ -L "$target" ]; then
    rm -f "$target"
  elif [ -f "$target/$MARKER" ] || grep -qs "^name:[[:space:]]*$SKILL_NAME$" "$target/SKILL.md"; then
    rm -rf "$target"
  elif [ "$FORCE" -eq 1 ]; then
    rm -rf "$target"
  else
    die "refusing to delete $target (not created by this installer); remove it manually"
  fi
}

uninstall_from() {
  local root="$1" target current
  target="$root/$SKILL_NAME"
  if [ -L "$target" ]; then
    current=$(resolve_path "$target" || true)
    if [ -z "$current" ] || [ "$current" = "$SRC" ] || [ "$FORCE" -eq 1 ]; then
      info "  - $target"
      [ "$DRY_RUN" -eq 1 ] || rm -f "$target"
      REMOVED="$REMOVED$target"$'\n'
    else
      warn "$target points to $current, not $SRC (use --force to remove anyway)"
    fi
  elif [ -e "$target" ]; then
    if [ "$FORCE" -eq 1 ] || [ -f "$target/$MARKER" ] || grep -qs "^name:[[:space:]]*$SKILL_NAME$" "$target/SKILL.md"; then
      info "  - $target"
      [ "$DRY_RUN" -eq 1 ] || do_remove "$target"
      REMOVED="$REMOVED$target"$'\n'
    else
      warn "skipping $target (not a minimax-media install)"
    fi
  else
    info "  = $target (not installed)"
  fi
}

post_install() {
  [ "$CHANGED" -eq 1 ] || return 0
  [ "$DRY_RUN" -eq 1 ] && return 0
  local first
  first=$(printf '%s' "$INSTALLED" | head -n 1)

  if command -v python3 >/dev/null 2>&1; then
    if ! python3 -m py_compile "$SRC"/scripts/mmx_common.py "$SRC"/scripts/mmx_image.py "$SRC"/scripts/mmx_video.py 2>/dev/null; then
      warn "python3 could not compile the skill scripts"
    fi
  else
    warn "python3 not found; the skill requires python3.9+"
  fi

  cat <<EOF

Installed. Next steps:

  1. Provide a pay-as-you-go API key (never commit it):
       export MINIMAX_API_KEY="sk-api-..."    # platform.minimax.cn > API Keys

  2. Restart the agent (pi: /reload) so it picks up the skill.

  3. Free sanity check, no network and no cost:
       python3 "$first/scripts/mmx_image.py" "test" -o /tmp/t.png --dry-run

  Then just ask the agent for an image or video, or call a script directly:
       python3 "$first/scripts/mmx_video.py" "Sunset over the sea, slow push in" -o sunset.mp4

EOF
}

# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
AGENTS=""
ALL=0
PROJECT=0
PROJECT_DIR="$PWD"
COPY=0
FORCE=0
UNINSTALL=0
DRY_RUN=0
LIST=0
INSTALLED=""
REMOVED=""
SEEN_ROOTS=""
CHANGED=0

add_agent() {
  local name raw="$1" canonical
  local IFS=','
  for name in $raw; do
    [ -z "$name" ] && continue
    canonical=$(canonical_agent "$name") || die "unknown agent '$name' (see --list)"
    case " $AGENTS " in *" $canonical "*) ;; *) AGENTS="$AGENTS $canonical" ;; esac
  done
}

while [ $# -gt 0 ]; do
  case "$1" in
    -a|--agent)       [ $# -ge 2 ] || die "$1 needs a value"; add_agent "$2"; shift 2 ;;
    --agents)         [ $# -ge 2 ] || die "$1 needs a value"; add_agent "$2"; shift 2 ;;
    --all)            ALL=1; shift ;;
    -p|--project)     PROJECT=1; shift ;;
    --project-dir)    [ $# -ge 2 ] || die "$1 needs a value"; PROJECT=1; PROJECT_DIR="$2"; shift 2 ;;
    -c|--copy)        COPY=1; shift ;;
    --link)           COPY=0; shift ;;
    -f|--force)       FORCE=1; shift ;;
    -u|--uninstall)   UNINSTALL=1; shift ;;
    -n|--dry-run)     DRY_RUN=1; shift ;;
    -l|--list)        LIST=1; shift ;;
    -h|--help)        usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

if [ "$LIST" -eq 1 ]; then
  list_agents
  exit 0
fi

if [ "$PROJECT" -eq 1 ]; then
  [ -d "$PROJECT_DIR" ] || die "project directory not found: $PROJECT_DIR"
  PROJECT_DIR=$(cd -- "$PROJECT_DIR" && pwd -P)
fi

find_source
check_source

# Choose agents: explicit -> all -> detected -> interactive fallback
if [ -z "$AGENTS" ]; then
  if [ "$ALL" -eq 1 ]; then
    AGENTS=" $ALL_AGENTS"
  else
    detected=""
    for agent in $ALL_AGENTS; do
      if agent_detected "$agent"; then detected="$detected $agent"; fi
    done
    if [ -n "$detected" ]; then
      AGENTS="$detected"
    elif [ -t 0 ]; then
      echo "No supported agent detected. Available:"
      echo "  $ALL_AGENTS"
      printf 'Install for which agent(s)? (comma-separated, or "all", empty to abort): '
      read -r answer || answer=""
      [ -n "$answer" ] || { info "Nothing to do."; exit 0; }
      add_agent "$answer"
    else
      die "no supported agent detected; pass --agent NAME or --all (see --list)"
    fi
  fi
fi

info "Source: $SRC"
[ "$COPY" -eq 1 ] && info "Mode:   copy" || info "Mode:   symlink"
[ "$PROJECT" -eq 1 ] && info "Scope:  project ($PROJECT_DIR)" || info "Scope:  user-wide"
[ "$DRY_RUN" -eq 1 ] && info "Dry run: no changes will be made"
echo

for agent in $AGENTS; do
  if [ "$PROJECT" -eq 1 ]; then
    root="$PROJECT_DIR/$(agent_project_dir "$agent")"
  else
    root=$(agent_global_dir "$agent")
  fi
  [ -n "$root" ] || die "no skills directory known for '$agent'"

  # Several agents share the same directory; only touch it once.
  case "$SEEN_ROOTS" in
    *"|$root|"*) continue ;;
  esac
  SEEN_ROOTS="$SEEN_ROOTS|$root|"

  agents_for_root="$agent"
  for other in $AGENTS; do
    [ "$other" = "$agent" ] && continue
    if [ "$PROJECT" -eq 1 ]; then
      other_root="$PROJECT_DIR/$(agent_project_dir "$other")"
    else
      other_root=$(agent_global_dir "$other")
    fi
    [ "$other_root" = "$root" ] && agents_for_root="$agents_for_root, $other"
  done

  info "[$agents_for_root] $root"
  if [ "$UNINSTALL" -eq 1 ]; then
    uninstall_from "$root"
  else
    install_to "$root"
  fi
done

if [ "$UNINSTALL" -eq 1 ]; then
  if [ -z "$REMOVED" ]; then
    info "Nothing removed."
  else
    info "Removed:"
    printf '%s' "$REMOVED" | sed 's/^/  /'
  fi
else
  post_install
fi
