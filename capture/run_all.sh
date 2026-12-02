#!/bin/zsh
# Full calibration + measurement chain. Progress goes to capture/run.log.
cd "$(dirname "$0")"
PY=../.venv/bin/python
{
  echo "== 1/6 locate LEDs (full view) $(date +%T)"; $PY calibrate.py || exit 1
  echo "== 2/6 crop $(date +%T)";                    $PY crop.py || exit 1
  echo "== 3/6 positions + diffuser $(date +%T)";    $PY calibrate2.py || exit 1
  echo "== 4/6 colour training data $(date +%T)"
  SEED=11 OUT=train_a.npz $PY collect.py 400 || exit 1
  SEED=23 OUT=train_b.npz $PY collect.py 600 || exit 1
  echo "== 5/6 train + blind test $(date +%T)";      $PY train.py || exit 1
  echo "== 6/6 transitions $(date +%T)";             $PY transitions.py || exit 1
  echo "== ALL DONE $(date +%T)"
} 2>&1 | grep --line-buffered -v "Broken pipe\|muxing\|Terminating\|trailer\|Error closing\|Error submitting\|Last message\|frame duplication" | tee run.log
