#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
新闻联播左栏数据 · 取 news.xhja.cn 最新一期

首页左栏的新闻联播是 iframe 挂载 news.xhja.cn 的文章页（带 ?embed=1）。
文章每天更新，日期不能写死在 index.html 里，所以抓一份 news.xhja.cn/xwlb/index.json，
把「最新一期的日期」落到 data/news.json，由 scripts/prerender.js 填进首页。

输出：data/news.json
    {"date": "2026-12-14", "url": "https://news.xhja.cn/xwlb/2026-12-14", "updated": "<ISO>"}

用法：
    python scripts/fetch_news_rail.py

失败（对方站点抖动 / 格式变了）只告警、退出码 0：保留上一次的 data/news.json，
不能让新闻联播数据抓取失败把热榜站每次 30 分钟的构建一起弄挂。
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

CST = timezone(timedelta(hours=8))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, 'data', 'news.json')
NEWS_INDEX = 'https://news.xhja.cn/xwlb/index.json'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36')

DATE_RE = re.compile(r'^(\d{4})-(\d{2})-(\d{2})$')
URL_RE = re.compile(r'^/xwlb/(\d{4}-\d{2}-\d{2})\.html$')


def fetch_json(url, retries=2, timeout=20):
    last = None
    for i in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={
                'User-Agent': UA,
                'Accept': 'application/json, */*',
                'Cache-Control': 'no-cache',
            })
            # 显式不走环境代理：NAS / CI 上有透明代理，内网域名走代理会失败
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode('utf-8'))
        except Exception as e:  # noqa: BLE001
            last = e
            if i < retries:
                time.sleep(1.5 * (i + 1))
    raise last


def pick_latest(entries):
    """从 news/index.json 里挑最新一期（按日期倒序取第一条可用的）。"""
    best = None
    for e in entries or []:
        if not isinstance(e, dict):
            continue
        date = (e.get('date') or '').strip()
        if not DATE_RE.match(date):
            continue
        url = (e.get('url') or '').strip()
        m = URL_RE.match(url)
        if m and m.group(1) != date:
            # 索引里的 url 和 date 对不上，宁可跳过也别让左栏挂错期
            continue
        if best is None or date > best[0]:
            best = (date, e)
    if not best:
        return None
    date, e = best
    return {
        'date': date,
        'url': 'https://news.xhja.cn/xwlb/%s' % date,
        'count': e.get('count') or 0,
        'title': (e.get('titles') or [''])[0],
    }


def main():
    try:
        entries = fetch_json(NEWS_INDEX)
    except Exception as e:  # noqa: BLE001
        print('新闻联播索引抓取失败（保留旧数据）：%s' % e)
        return 0

    latest = pick_latest(entries)
    if not latest:
        print('新闻联播索引为空或格式异常（保留旧数据）')
        return 0

    payload = dict(latest)
    payload['updated'] = datetime.now(CST).isoformat(timespec='seconds')

    # 内容没变就不重写，避免每次 30 分钟都产生一次无意义的提交
    old = None
    if os.path.exists(OUT_PATH):
        try:
            with open(OUT_PATH, encoding='utf-8') as f:
                old = json.load(f)
        except Exception:  # noqa: BLE001
            old = None
    if isinstance(old, dict) and old.get('date') == payload['date']:
        old['updated'] = payload['updated']
        payload = old

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
    print('新闻联播最新一期：%s  %s' % (payload['date'], payload['url']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
