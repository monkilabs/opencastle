#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────────────────────────
# OpenCastle demo video — narration first, then terminal recordings
# timed to it, then one MP4.
#
#   ./build.sh check     # verify the tools
#   ./build.sh tts       # narration per scene (audio/)
#   ./build.sh tapes     # VHS tapes timed to the narration (tapes/)
#   ./build.sh titles    # intro and closing cards (clips/)
#   ./build.sh vhs       # a fresh demo project, then record every tape (clips/)
#   ./build.sh compose   # scenes + narration + music → output/opencastle-demo.mp4
#   ./build.sh publish   # copy it to website/public/, with a still of it
#   ./build.sh all       # everything but publish
#
# The narration below is the only copy of it. Every command the video runs
# is the repository's own CLI (bin/cli.mjs, which loads dist/ — build first),
# reached through an `npx` shim, so what is on screen is what this source
# tree does.
# ─────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$SCRIPT_DIR"

export PATH="$PATH:$HOME/Library/Python/3.9/bin"

mkdir -p clips audio assets output tapes

# ── Video ─────────────────────────────────────────────────────
WIDTH=1280
HEIGHT=720
BG_COLOR="0x0a0a0f"
LOGO_PATH="$REPO_ROOT/website/src/images/opencastle-logo.png"
TTS_VOICE="${TTS_VOICE:-en-US-AvaNeural}"

# ── Demo project ──────────────────────────────────────────────
# Its own HOME, so nothing of the person recording is read or shown.
DEMO_ROOT="${DEMO_ROOT:-/tmp/opencastle-demo}"
DEMO_PROJECT="$DEMO_ROOT/acme-shop"
DEMO_HOME="$DEMO_ROOT/home"
DEMO_BIN="$DEMO_ROOT/bin"
# The version the demo runs as, which `init` prints. A release sets it only on
# npm, so the tree's own package.json says 1.0.0. The default is the last
# release; name the next one when the video shows something that comes with it.
DEMO_VERSION="${DEMO_VERSION:-$(git -C "$REPO_ROOT" describe --tags --abbrev=0 | sed 's/^v//')}"

# ── Scenes ────────────────────────────────────────────────────
# Title cards for the first and last; a terminal recording for the rest.
# The narration is spoken text, so names are spelled the way they sound.
SCENE_KEYS=(
  01-intro
  02-scan
  03-init
  04-lessons
  05-team
  06-drift
  07-thanks
)

SCENE_TEXTS=(
  "Your AI assistant learns your project while you work. What it learns stays on your machine. OpenCastle gives it to the whole team."
  "This is a Next.js app that somebody has built with Claude Code for a while. N P X OpenCastle scan counts what the assistant remembers about it. Five memories, and none of them reached a teammate. Scan writes nothing, sends nothing, and runs in any repository, before you set anything up."
  "OpenCastle init sets it up. It reads the repository, finds Claude Code and Cursor, Next.js, Supabase and Vitest, shows every place it writes to, and asks once."
  "From now on, a hook runs this command whenever a Claude Code session ends. What the assistant learned about the project becomes a lesson, a file you can read. The fifth memory is about the person, so it stays private."
  "The lessons go into a pull request, and the team reviews them like code. Once it's merged, scan says that four reached a teammate. And this is the rule Cursor loads before every task. What Claude Code learned, Cursor now knows, on everybody's machine."
  "Every other file comes from the same folder. When someone edits a generated one by hand, sync check fails and names the file, and sync puts it back."
  "Find your own number. Run N P X OpenCastle scan in your project. The docs are at opencastle dot dev. Thanks for watching."
)

TITLE_SCENES=" 01-intro 07-thanks "

# ── Helpers ───────────────────────────────────────────────────
duration() {
  ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$1"
}

# What is left of a scene's narration after `used` seconds, as a VHS sleep;
# at least a second, so the last output stays on screen.
rest_of() {
  local audio="$1" used="$2"
  local left
  left=$(echo "$(duration "$audio") - $used + 0.8" | bc)
  if (( $(echo "$left < 1" | bc) )); then left=1; fi
  echo "$(echo "$left * 1000" | bc | cut -d. -f1)ms"
}

# Seconds VHS takes to type a string at TYPING_MS per character.
TYPING_MS=35
typed() {
  echo "${#1} * $TYPING_MS / 1000" | bc -l
}

check_tools() {
  local missing=0
  local cmd
  # Run, not only looked up: an ffmpeg whose library another upgrade removed is
  # still on the PATH.
  for cmd in "vhs --version" "ffmpeg -version" "ffprobe -version" "node --version" "bc --version" "git --version" "edge-tts --version"; do
    if $cmd &>/dev/null; then echo "✅ ${cmd% *}"; else echo "❌ Missing, or does not run: ${cmd% *}"; missing=1; fi
  done
  if [[ ! -f "$REPO_ROOT/dist/cli/init.js" ]]; then
    echo "❌ dist/ is not built — run npm run cli:build in the repository"
    missing=1
  fi
  [[ $missing -eq 1 ]] && exit 1
  echo -e "\nAll tools ready."
}

# ── Narration ─────────────────────────────────────────────────
generate_tts() {
  echo "🎙  Generating narration..."
  local i
  for (( i=0; i<${#SCENE_KEYS[@]}; i++ )); do
    local key="${SCENE_KEYS[$i]}"
    local out="audio/${key}.mp3"
    # Regenerated when the text changes, not only when the file is missing:
    # a stale take is how the last video kept narrating removed features.
    local stamp="audio/${key}.txt"
    if [[ -f "$out" && -f "$stamp" && "$(cat "$stamp")" == "${SCENE_TEXTS[$i]}" ]]; then
      echo "  ⏭  ${key} ($(duration "$out")s)"
      continue
    fi
    if ! edge-tts --voice "$TTS_VOICE" --text "${SCENE_TEXTS[$i]}" --write-media "$out"; then
      echo "❌ ${key}: no narration. The service refuses old clients: upgrade edge-tts" >&2
      exit 1
    fi
    printf '%s' "${SCENE_TEXTS[$i]}" > "$stamp"
    echo "  🔊 ${key} ($(duration "$out")s)"
  done
}

# ── The demo project, as the video starts it ──────────────────
setup_demo_project() {
  rm -rf "$DEMO_ROOT"
  mkdir -p "$DEMO_PROJECT" "$DEMO_HOME" "$DEMO_BIN"

  # `npx opencastle …` runs this repository's CLI, from a copy that knows its
  # version; anything else is real npx.
  mkdir -p "$DEMO_ROOT/opencastle"
  cp -R "$REPO_ROOT/bin" "$REPO_ROOT/src" "$REPO_ROOT/dist" "$DEMO_ROOT/opencastle/"
  ln -s "$REPO_ROOT/node_modules" "$DEMO_ROOT/opencastle/node_modules"
  sed "s/^  \"version\": .*/  \"version\": \"$DEMO_VERSION\",/" "$REPO_ROOT/package.json" > "$DEMO_ROOT/opencastle/package.json"
  local real_npx
  real_npx="$(command -v npx)"
  cat > "$DEMO_BIN/npx" << SHIM
#!/usr/bin/env bash
if [[ "\${1:-}" == "opencastle" ]]; then
  shift
  exec node "$DEMO_ROOT/opencastle/bin/cli.mjs" "\$@"
fi
exec "$real_npx" "\$@"
SHIM
  chmod +x "$DEMO_BIN/npx"

  printf '[user]\n\tname = Acme Dev\n\temail = dev@acme.example\n[init]\n\tdefaultBranch = main\n' > "$DEMO_HOME/.gitconfig"

  cd "$DEMO_PROJECT"
  cat > package.json << 'JSON'
{
  "name": "acme-shop",
  "private": true,
  "scripts": { "dev": "next dev", "build": "next build", "test": "vitest run" },
  "dependencies": { "next": "15.5.0", "react": "19.1.0", "@supabase/supabase-js": "2.57.0" },
  "devDependencies": { "vitest": "3.2.0", "typescript": "5.9.0" }
}
JSON
  printf '# Acme Shop\n\n- Use pnpm, never npm.\n- Money is integer cents.\n' > CLAUDE.md
  printf 'Use pnpm. Money is integer cents.\n' > .cursorrules
  HOME="$DEMO_HOME" git init -q
  HOME="$DEMO_HOME" git add -A
  HOME="$DEMO_HOME" git commit -qm "Acme Shop"
  # The repository the team pulls from.
  HOME="$DEMO_HOME" git init -q --bare "$DEMO_ROOT/acme-shop.git"
  HOME="$DEMO_HOME" git remote add origin "$DEMO_ROOT/acme-shop.git"
  HOME="$DEMO_HOME" git push -q -u origin main
  cd "$SCRIPT_DIR"
  write_demo_memories
}

# What Claude Code remembers about the demo project after some weeks of work,
# in the files it writes: four about the project, one about the person.
write_demo_memories() {
  local store
  store="$DEMO_HOME/.claude/projects/$(cd "$DEMO_PROJECT" && pwd -P | sed 's/[^A-Za-z0-9]/-/g')/memory"
  mkdir -p "$store"
  remember() { # <file> <type> <description> <text>
    printf -- '---\nname: %s\ndescription: "%s"\nmetadata:\n  type: %s\n---\n\n%s\n' "$1" "$3" "$2" "$4" > "$store/$1.md"
    printf -- '- [%s](%s.md)\n' "$3" "$1" >> "$store/MEMORY.md"
  }
  remember build-needs-webpack project "The build needs --webpack until the PDF worker supports Turbopack" \
    "\`next build\` fails on the invoice PDF worker with Turbopack. Build with \`pnpm build --webpack\`."
  remember staging-rate-limit project "The staging API allows ten requests a minute" \
    "A test run that loops over orders gets a 429 after the tenth. Seed the orders with \`pnpm seed\` instead."
  remember refunds-are-negative feedback "Refunds are negative order lines, not a status" \
    "Reports add the lines up, so an order with a refund needs no special case. Do not add a refunded status."
  remember supabase-policies reference "New tables need a row level security policy in the same migration" \
    "The policies are in \`supabase/migrations\`. Without one, the table reads as empty."
  remember short-answers user "Prefers short answers" \
    "Wants the result first, and no summary at the end."
}

# ── Tapes ─────────────────────────────────────────────────────
generate_tapes() {
  echo "📝 Generating tapes timed to the narration..."

  local header="Set FontSize 16
Set Width ${WIDTH}
Set Height ${HEIGHT}
Set Theme \"Catppuccin Mocha\"
Set TypingSpeed ${TYPING_MS}ms
Set Padding 16
Set Framerate 30
Set Shell \"bash\"
Set WindowBar Colorful"

  # Every scene starts in the project, with the demo's HOME and npx shim, at a
  # bare prompt. Hidden, so the video starts on an empty terminal.
  local hidden="Hide
Type \"export HOME=${DEMO_HOME} PATH=${DEMO_BIN}:\$PATH PS1='\$ ' && cd ${DEMO_PROJECT} && clear\"
Enter
Sleep 600ms"
  local prelude="${hidden}
Show"

  local cmd1 cmd2 cmd3 cmd4 used

  # 02 — the number, before anything is set up
  cmd1="npx opencastle scan"
  used=$(echo "4.5 + $(typed "$cmd1")" | bc -l)
  cat > tapes/02-scan.tape << TAPE
Output clips/02-scan.mp4
${header}
Set FontSize 20

${prelude}

Sleep 4500ms
Type "${cmd1}"
Enter
Sleep $(rest_of audio/02-scan.mp3 "$used")
TAPE

  # 03 — init, answering its one question
  cmd1="npx opencastle init"
  used=$(echo "0.5 + $(typed "$cmd1") + 5.5" | bc -l)
  cat > tapes/03-init.tape << TAPE
Output clips/03-init.mp4
${header}

${prelude}

Sleep 500ms
Type "${cmd1}"
Enter
# The plan, then "Set this up? [Y/n]"
Sleep 5500ms
Enter
Sleep $(rest_of audio/03-init.mp3 "$used")
TAPE

  # 04 — what the hook does when a session ends, and one of the lessons
  cmd1="npx opencastle promote memory"
  cmd2="clear && cat .opencastle/lessons/*webpack*"
  used=$(echo "0.5 + $(typed "$cmd1") + 7.5 + $(typed "$cmd2")" | bc -l)
  cat > tapes/04-lessons.tape << TAPE
Output clips/04-lessons.mp4
${header}
Set FontSize 18

${prelude}

Sleep 500ms
Type "${cmd1}"
Enter
Sleep 7500ms
Type "${cmd2}"
Enter
Sleep $(rest_of audio/04-lessons.mp3 "$used")
TAPE

  # 05 — merged (hidden: a branch, its merge and the push), and what the team has
  local merge="git checkout -qb lessons && git add -A && git commit -qm 'Add OpenCastle' && git checkout -q main && git merge -q lessons && git push -q origin main && clear"
  cmd1="# The pull request is merged."
  cmd2="npx opencastle scan"
  cmd3="clear && cat .cursor/rules/opencastle-lessons.mdc"
  used=$(echo "0.5 + $(typed "$cmd1") + 1.5 + $(typed "$cmd2") + 7 + $(typed "$cmd3")" | bc -l)
  cat > tapes/05-team.tape << TAPE
Output clips/05-team.mp4
${header}
Set FontSize 18

${hidden}
Type "${merge}"
Enter
Sleep 2500ms
Show

Sleep 500ms
Type "${cmd1}"
Enter
Sleep 1500ms
Type "${cmd2}"
Enter
Sleep 7000ms
Type "${cmd3}"
Enter
Sleep $(rest_of audio/05-team.mp3 "$used")
TAPE

  # 06 — a hand edit, caught, put back
  cmd1="echo 'Push straight to main.' >> .claude/skills/git-workflow/SKILL.md"
  cmd2="npx opencastle sync --check"
  cmd3="clear && npx opencastle sync --yes"
  cmd4="npx opencastle sync --check"
  used=$(echo "0.5 + $(typed "$cmd1") + 0.6 + $(typed "$cmd2") + 4 + $(typed "$cmd3") + 2.5 + $(typed "$cmd4")" | bc -l)
  cat > tapes/06-drift.tape << TAPE
Output clips/06-drift.mp4
${header}
Set FontSize 18

${prelude}

Sleep 500ms
Type "${cmd1}"
Enter
Sleep 600ms
Type "${cmd2}"
Enter
Sleep 4000ms
Type "${cmd3}"
Enter
Sleep 2500ms
Type "${cmd4}"
Enter
Sleep $(rest_of audio/06-drift.mp3 "$used")
TAPE

  echo "✅ Tapes in tapes/"
}

# ── Title cards ───────────────────────────────────────────────
generate_title_cards() {
  echo "🎨 Title cards..."
  local d
  # No fade-in: the first frame is what a video player shows before play, and
  # a fade made it black.
  d=$(echo "$(duration audio/01-intro.mp3) + 1" | bc)
  ffmpeg -y -loglevel error \
    -f lavfi -i "color=c=${BG_COLOR}:s=${WIDTH}x${HEIGHT}:d=${d}:r=30" -i "$LOGO_PATH" \
    -filter_complex "[1:v]scale=400:-1[logo];[0:v][logo]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p" \
    -c:v libx264 -preset fast -crf 18 -t "$d" clips/01-intro.mp4

  d=$(echo "$(duration audio/07-thanks.mp3) + 5" | bc)
  ffmpeg -y -loglevel error \
    -f lavfi -i "color=c=${BG_COLOR}:s=${WIDTH}x${HEIGHT}:d=${d}:r=30" -i "$LOGO_PATH" \
    -filter_complex "[1:v]scale=320:-1[logo];[0:v][logo]overlay=(W-w)/2:(H-h)/2:format=auto,fade=t=in:st=0:d=1,fade=t=out:st=$(echo "$d - 2" | bc):d=2,format=yuv420p" \
    -c:v libx264 -preset fast -crf 18 -t "$d" clips/07-thanks.mp4
  echo "✅ Title cards in clips/"
}

# ── Record ────────────────────────────────────────────────────
record_vhs() {
  echo "🎥 Recording..."
  # In order, on one project: each scene starts where the last one ended.
  setup_demo_project
  local key
  for key in "${SCENE_KEYS[@]}"; do
    [[ "$TITLE_SCENES" == *" $key "* ]] && continue
    echo "  📹 ${key}"
    vhs "tapes/${key}.tape" 2>&1 | grep -v '^$' | sed 's/^/     /'
  done
  echo "✅ Recordings in clips/"
}

# ── Compose ───────────────────────────────────────────────────
compose_video() {
  echo "🎬 Composing..."

  ffmpeg -y -loglevel error \
    -f lavfi -i "color=c=${BG_COLOR}:s=${WIDTH}x${HEIGHT}:d=1:r=30" \
    -f lavfi -i "anullsrc=r=44100:cl=stereo" \
    -c:v libx264 -preset fast -crf 18 -c:a aac -b:a 128k -t 1 -shortest clips/_pause.mp4

  # Each scene runs as long as the longer of its picture and its narration:
  # the last frame holds, or the narration is padded with silence. Cutting to
  # the shorter one clipped the end of a command's output, or of a sentence.
  local inputs=() filter="" n=0 key
  for key in "${SCENE_KEYS[@]}"; do
    local video="clips/${key}.mp4" audio="audio/${key}.mp3" out="clips/_scene-${key}.mp4"
    if [[ ! -f "$video" || ! -f "$audio" ]]; then
      echo "  ❌ Missing $video or $audio"
      exit 1
    fi
    local len
    len=$(printf '%s\n%s\n' "$(duration "$video")" "$(duration "$audio")" | sort -g | tail -1)
    echo "  🎞  ${key} (${len}s)"
    ffmpeg -y -loglevel error -i "$video" -i "$audio" \
      -filter_complex "[0:v]tpad=stop_mode=clone:stop_duration=60,scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=${BG_COLOR},fps=30,format=yuv420p[v];[1:a]aresample=44100,apad[a]" \
      -map "[v]" -map "[a]" -t "$len" \
      -c:v libx264 -preset fast -crf 20 -c:a aac -b:a 160k -ac 2 "$out"
    if (( n > 0 )); then
      inputs+=(-i clips/_pause.mp4)
      filter+="[$((${#inputs[@]} / 2 - 1)):v:0][$((${#inputs[@]} / 2 - 1)):a:0]"
    fi
    inputs+=(-i "$out")
    filter+="[$((${#inputs[@]} / 2 - 1)):v:0][$((${#inputs[@]} / 2 - 1)):a:0]"
    n=$((n + 1))
  done
  local parts=$((${#inputs[@]} / 2))

  ffmpeg -y -loglevel error "${inputs[@]}" \
    -filter_complex "${filter}concat=n=${parts}:v=1:a=1[v][a]" \
    -map "[v]" -map "[a]" -c:v libx264 -preset slow -crf 18 -c:a aac -b:a 192k \
    -movflags +faststart output/_no-music.mp4

  local total
  total=$(duration output/_no-music.mp4)
  if [[ -f assets/bg-music.mp3 ]]; then
    echo "  🎵 Mixing assets/bg-music.mp3 at 12%"
    ffmpeg -y -loglevel error -i output/_no-music.mp4 -i assets/bg-music.mp3 \
      -filter_complex "[1:a]volume=0.12,afade=t=out:st=$(echo "$total - 4" | bc):d=4[bg];[0:a][bg]amix=inputs=2:duration=first:dropout_transition=3:normalize=0[a]" \
      -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -movflags +faststart output/opencastle-demo.mp4
  else
    cp output/_no-music.mp4 output/opencastle-demo.mp4
    echo "  ℹ️  No assets/bg-music.mp3 — composed without music"
  fi

  echo ""
  echo "✅ output/opencastle-demo.mp4 — ${WIDTH}×${HEIGHT}, $(duration output/opencastle-demo.mp4)s, $(du -h output/opencastle-demo.mp4 | cut -f1)"
}

publish_video() {
  cp output/opencastle-demo.mp4 "$REPO_ROOT/website/public/opencastle-demo.mp4"
  # The still the site and the README show: the first scene's answer.
  ffmpeg -y -loglevel error -sseof -1 -i clips/02-scan.mp4 -frames:v 1 -q:v 3 "$REPO_ROOT/website/public/opencastle-demo.jpg"
  echo "✅ Copied to website/public/: opencastle-demo.mp4 and its still, opencastle-demo.jpg"
}

case "${1:-help}" in
  check)   check_tools ;;
  tts)     generate_tts ;;
  tapes)   generate_tapes ;;
  titles)  generate_title_cards ;;
  vhs)     record_vhs ;;
  compose) compose_video ;;
  publish) publish_video ;;
  all)
    check_tools
    generate_tts
    generate_tapes
    generate_title_cards
    record_vhs
    compose_video
    ;;
  *)
    sed -n '4,15p' "$0" | sed 's/^# \{0,1\}//'
    ;;
esac
