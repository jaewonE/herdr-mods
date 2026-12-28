#!/usr/bin/python3
"""시험용 usage.py: $FAKE_HC_DIR/usage-<provider>.json 을 그대로 낸다. usage-delay 초만큼 늦출 수 있다."""
import json
import os
import sys
import time

d = os.environ["FAKE_HC_DIR"]
with open(os.path.join(d, "usage-calls"), "a") as f:
    f.write(sys.argv[1] + "\n")
try:
    with open(os.path.join(d, "usage-delay")) as f:
        time.sleep(float(f.read()))
except FileNotFoundError:
    pass
try:
    with open(os.path.join(d, "usage-%s.json" % sys.argv[1])) as f:
        print(f.read())
except FileNotFoundError:
    print(json.dumps({"ok": False, "error": "로그인 정보 없음"}, ensure_ascii=False))
