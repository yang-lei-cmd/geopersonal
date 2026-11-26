#!/usr/bin/env python3
import os
from datetime import datetime, date

# Check ima directory for new files today
ima_dir = r"E:\geo\ima"
output_dir = r"E:\geo\output\ima_1123_extract"

today = date.today()

print(f"=== Checking for files modified today ({today}) ===\n")

for root, dirs, files in os.walk(ima_dir):
    for f in files:
        filepath = os.path.join(root, f)
        mtime = datetime.fromtimestamp(os.path.getmtime(filepath))
        if mtime.date() == today:
            size = os.path.getsize(filepath)
            print(f"[NEW] {filepath}")
            print(f"      Modified: {mtime}, Size: {size:,} bytes")

print("\n=== Checking output directory for new images ===\n")
for root, dirs, files in os.walk(output_dir):
    for f in files:
        if f.lower().endswith(('.png', '.jpg', '.jpeg', '.webp')):
            filepath = os.path.join(root, f)
            mtime = datetime.fromtimestamp(os.path.getmtime(filepath))
            if mtime.date() == today:
                size = os.path.getsize(filepath)
                print(f"[NEW IMG] {filepath}")
                print(f"      Modified: {mtime}, Size: {size:,} bytes")

print("\nDone.")