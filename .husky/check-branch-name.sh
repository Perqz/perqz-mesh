#!/bin/sh
# Block agent-prefixed branch names (antigravity/, codex/, claude/ -- any case).
# Branches should be named for the work, not the tool that produced them.
branch=$(git symbolic-ref --short -q HEAD 2>/dev/null || git rev-parse --abbrev-ref HEAD 2>/dev/null)
lb=$(printf '%s' "$branch" | tr '[:upper:]' '[:lower:]')
case "$lb" in
  antigravity/*|codex/*|claude/*)
    echo "" >&2
    echo "BLOCKED: branch name '$branch' uses a forbidden agent prefix." >&2
    echo "Do not name branches antigravity/*, codex/*, or claude/* (any case)." >&2
    echo "Rename it, then retry:   git branch -m <descriptive-name>" >&2
    echo "" >&2
    exit 1
    ;;
esac
exit 0
