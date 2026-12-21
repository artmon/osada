#!/usr/bin/env python3
"""Программная генерация иконок PWA «Осада» (щит с башней).

Запуск: python3 scripts/generate-icons.py
Требует Pillow. Мастер рисуется в 1024×1024 с суперсэмплингом ×2,
затем уменьшается до 512/192. Maskable-вариант — тот же рисунок
в безопасной зоне 80% на фоновом квадрате без прозрачности.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / 'public' / 'icons'
MASTER = 2048  # рисуем в 2× от 1024 и уменьшаем

BG_TOP = (31, 26, 18)
BG_BOTTOM = (16, 13, 9)
GOLD = (234, 179, 8)
GOLD_LIGHT = (250, 204, 21)
GOLD_DARK = (161, 98, 7)
INNER = (36, 29, 20)
BLUE = (59, 130, 246)
BLUE_DARK = (30, 64, 140)


def background(size: int) -> Image.Image:
    img = Image.new('RGB', (size, size), BG_BOTTOM)
    draw = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        color = tuple(round(BG_TOP[i] * (1 - t) + BG_BOTTOM[i] * t) for i in range(3))
        draw.line([(0, y), (size, y)], fill=color)
    # Мягкое золотое свечение за щитом.
    glow = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r = round(size * 0.42)
    gd.ellipse((size // 2 - r, size // 2 - r, size // 2 + r, size // 2 + r), fill=(234, 179, 8, 46))
    glow = glow.filter(ImageFilter.GaussianBlur(round(size * 0.08)))
    img = Image.alpha_composite(img.convert('RGBA'), glow).convert('RGB')
    return img


def shield_points(cx: float, top: float, width: float, height: float):
    left = cx - width / 2
    right = cx + width / 2
    shoulder = top + height * 0.58
    return [
        (left, top),
        (right, top),
        (right, shoulder),
        (cx, top + height),
        (left, shoulder),
    ]


def draw_emblem(img: Image.Image, scale: float = 1.0) -> None:
    size = img.size[0]
    draw = ImageDraw.Draw(img)
    cx = size / 2
    cy = size / 2
    s = size * scale

    shield_w = s * 0.60
    shield_h = s * 0.72
    shield_top = cy - shield_h * 0.52
    outer = shield_points(cx, shield_top, shield_w, shield_h)
    draw.polygon(outer, fill=GOLD)
    inner = shield_points(cx, shield_top + s * 0.035, shield_w - s * 0.07, shield_h - s * 0.075)
    draw.polygon(inner, fill=INNER)

    # Башня: три зубца, корпус, синий пояс и ворота.
    tower_w = s * 0.30
    tower_h = s * 0.34
    tower_left = cx - tower_w / 2
    tower_top = cy - tower_h * 0.62
    tower_bottom = tower_top + tower_h
    merlon_w = tower_w * 0.26
    merlon_h = s * 0.045
    gap = (tower_w - merlon_w * 3) / 2
    for i in range(3):
        x0 = tower_left + i * (merlon_w + gap)
        draw.rectangle([x0, tower_top - merlon_h, x0 + merlon_w, tower_top + s * 0.01], fill=GOLD_LIGHT)
    draw.rectangle([tower_left, tower_top, tower_left + tower_w, tower_bottom], fill=GOLD)
    draw.rectangle(
        [tower_left + tower_w * 0.10, tower_top + tower_h * 0.18,
         tower_left + tower_w * 0.90, tower_top + tower_h * 0.52],
        fill=INNER,
    )
    # Окна-бойницы.
    win_w = tower_w * 0.12
    win_h = tower_h * 0.10
    for i in range(3):
        x0 = tower_left + tower_w * (0.20 + i * 0.26)
        draw.rectangle([x0, tower_top + tower_h * 0.24, x0 + win_w, tower_top + tower_h * 0.24 + win_h], fill=GOLD_DARK)
    # Ворота.
    gate_w = tower_w * 0.34
    gate_h = tower_h * 0.30
    draw.rounded_rectangle(
        [cx - gate_w / 2, tower_bottom - gate_h, cx + gate_w / 2, tower_bottom],
        radius=gate_w * 0.45,
        fill=INNER,
    )
    # Синий акцент — пояс у основания башни.
    draw.rectangle(
        [tower_left, tower_bottom - s * 0.035, tower_left + tower_w, tower_bottom],
        fill=BLUE,
    )
    draw.rectangle(
        [tower_left, tower_bottom - s * 0.012, tower_left + tower_w, tower_bottom],
        fill=BLUE_DARK,
    )


def save_icon(path: Path, master: Image.Image, size: int) -> None:
    master.resize((size, size), Image.LANCZOS).save(path, optimize=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    master = background(MASTER)
    draw_emblem(master, scale=0.94)
    save_icon(OUT / 'icon-512.png', master, 512)
    save_icon(OUT / 'icon-192.png', master, 192)

    maskable = background(MASTER)
    draw_emblem(maskable, scale=0.74)
    save_icon(OUT / 'maskable-512.png', maskable, 512)
    save_icon(OUT / 'maskable-192.png', maskable, 192)

    # Квадратная иконка для apple-touch-icon и favicon.
    save_icon(OUT / 'apple-touch-icon.png', master, 180)
    save_icon(OUT / 'favicon-32.png', master, 32)

    print('Иконки:', ', '.join(sorted(p.name for p in OUT.glob('*.png'))))


if __name__ == '__main__':
    main()
