#!/usr/bin/env bash
set -euo pipefail

# Manages the orphan `data` branch lifecycle (ADR 0002):
#   1. bootstrap <data_dir> <remote_url>
#      Clones remote `data` branch if present, or initializes a clean orphan `data` branch on Day 1.
#   2. commit-and-push <data_dir> <date> [--squash]
#      Commits updated state/ & editions/ and pushes to `origin data`.
#      With --squash (Day 4 after cross-month backfill grace window), replaces `data` history with
#      a single parentless root commit containing 100% of the working tree and force-pushes.

CMD="${1:-}"
DATA_DIR="${2:-}"

if [ -z "$CMD" ] || [ -z "$DATA_DIR" ]; then
  echo "Usage:" >&2
  echo "  $0 bootstrap <data_dir> <remote_url>" >&2
  echo "  $0 commit-and-push <data_dir> <date> [--squash]" >&2
  exit 2
fi

configure_git_identity() {
  local dir="$1"
  if ! git -C "$dir" config user.name >/dev/null 2>&1; then
    git -C "$dir" config user.name "github-actions[bot]"
  fi
  if ! git -C "$dir" config user.email >/dev/null 2>&1; then
    git -C "$dir" config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  fi
}

case "$CMD" in
  bootstrap)
    REMOTE_URL="${3:-}"
    if [ -z "$REMOTE_URL" ]; then
      echo "Missing <remote_url> for bootstrap" >&2
      exit 2
    fi

    rm -rf "$DATA_DIR"

    if git ls-remote --exit-code --heads "$REMOTE_URL" data >/dev/null 2>&1; then
      echo "Remote 'data' branch found; cloning single branch into $DATA_DIR"
      git clone --branch data --single-branch "$REMOTE_URL" "$DATA_DIR"
    else
      echo "Remote 'data' branch not found; initializing Day-1 orphan 'data' branch in $DATA_DIR"
      mkdir -p "$DATA_DIR"
      git -C "$DATA_DIR" init -q
      git -C "$DATA_DIR" remote add origin "$REMOTE_URL"
      git -C "$DATA_DIR" checkout --orphan data
    fi

    configure_git_identity "$DATA_DIR"
    ;;

  commit-and-push)
    DATE_STR="${3:-}"
    SQUASH_FLAG="${4:-}"
    if [ -z "$DATE_STR" ]; then
      echo "Missing <date> for commit-and-push" >&2
      exit 2
    fi

    configure_git_identity "$DATA_DIR"
    git -C "$DATA_DIR" add -A

    if [ "$SQUASH_FLAG" = "--squash" ]; then
      if [ -z "$(git -C "$DATA_DIR" ls-files)" ]; then
        echo "No tracked files to squash; skipping."
        exit 0
      fi
      TREE_HASH="$(git -C "$DATA_DIR" write-tree)"
      ROOT_COMMIT="$(git -C "$DATA_DIR" commit-tree "$TREE_HASH" -m "chore(data): monthly lossless squash (${DATE_STR})")"
      git -C "$DATA_DIR" update-ref refs/heads/data "$ROOT_COMMIT"
      git -C "$DATA_DIR" symbolic-ref HEAD refs/heads/data
      git -C "$DATA_DIR" reset --hard -q "$ROOT_COMMIT"
      git -C "$DATA_DIR" push --force origin data
      echo "Completed lossless orphan squash on 'data' branch (${DATE_STR})."
    else
      if git -C "$DATA_DIR" rev-parse --verify HEAD >/dev/null 2>&1 && git -C "$DATA_DIR" diff --cached --quiet; then
        echo "No data changes to commit for ${DATE_STR}."
        exit 0
      fi
      git -C "$DATA_DIR" commit -m "chore(data): daily update (${DATE_STR})"
      git -C "$DATA_DIR" push -u origin data
      echo "Committed and pushed daily update to 'data' branch (${DATE_STR})."
    fi
    ;;

  *)
    echo "Unknown command: $CMD" >&2
    exit 2
    ;;
esac
