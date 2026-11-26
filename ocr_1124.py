#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
OCR 11.24 目录下的 6 张图片
使用 RapidOCR - 用系统 Python 运行 (C:\Python314\python.exe)
"""
import os
import sys
import io

# Force UTF-8 output
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

from rapidocr_onnxruntime import RapidOCR

ocr = RapidOCR()

img_dir = r"E:\geo\ima\11.24"
img_files = [
    "1065a7d50feef8fa844418e2185afa45.jpg",
    "2ad90541afb213437d19c19061971454.jpg",
    "313577f0eb96b2d22895328be993e9bb.jpg",
    "8f9ee713fb74699fdf7c6b9a8c161d36.jpg",
    "e747b03c6e12c2179ce4b27ac3ec4058.jpg",
    "f940c34c2d89a26f77fbfd5ba4d1b416.jpg"
]

print("=" * 60)
print(f"OCR 识别结果: {img_dir}")
print("=" * 60)

for img_file in img_files:
    img_path = os.path.join(img_dir, img_file)
    print(f"\n--- {img_file} ---")
    try:
        result, elapse = ocr(img_path)
        print(f"Result type: {type(result)}, elapse: {elapse}")
        if result:
            for line in result:
                if isinstance(line, (list, tuple)) and len(line) >= 3:
                    text = str(line[1])
                    score = line[2]
                    # Convert score to float if it's a string
                    try:
                        score_val = float(score)
                        print(f"  [{score_val:.3f}] {text}")
                    except:
                        print(f"  [score:{score}] {text}")
                elif isinstance(line, str):
                    print(f"  {line}")
                else:
                    print(f"  {line}")
        else:
            print("  (无识别结果)")
    except Exception as e:
        print(f"  错误: {e}")
        import traceback
        traceback.print_exc()

print("\n" + "=" * 60)
print("完成")