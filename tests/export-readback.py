"""Check files from export-screen.cjs against the actual browser preview."""
import csv
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
sizes = dict(projects=(5,6), combined=(7,10), customers=(3,2), contracts=(3,4),
             prospects=(5,11), maintenance=(5,9), periodic=(3,8),billing=(8,16),all=(13,27))
for key, (count, width) in sizes.items():
    desktop = (root / (key+'1440.csv')).read_bytes()
    assert desktop == (root / (key+'390.csv')).read_bytes()
    assert desktop.startswith(b'\xef\xbb\xbf') and b'MUST_NOT_EXPORT' not in desktop
    with (root / (key+'1440.csv')).open(encoding='utf-8-sig', newline='') as stream:
        headers, *body = csv.reader(stream, strict=True)
    for w in ['1440', '390']:
        assert json.loads((root / (key+w+'.json')).read_text()) == [headers]+body[:3]
    assert len(body) == count and len(headers) == len(set(headers)) == width, (key,len(body),len(headers))
    assert all(len(line) == width for line in body)
    assert all('■' not in h and h for h in headers)
    rows = [dict(zip(headers, r)) for r in body]
    if key == 'projects':
        assert rows[0]['発電所名'] == '架空,発電所「南」'
        assert rows[0]['住所'] == 'テスト町"西"\n２番地'
        assert [r['顧客名'] for r in rows] == ['架空株式会社', '架空株式会社', '', '架空 未連携', '架空 候補']
    if key == 'combined':
        assert [r['契約ID'] for r in rows] == ['21','22','23','','','','']
        assert rows[1]['契約の保管区分'] == '保管済み' and not rows[2]['発電所名']
    if key == 'prospects':
        assert rows[0]['顧客名（発電所の現所有者）'] == '架空株式会社'
        assert [r['見込み顧客名'] for r in rows[:2]] == ['架空 候補','引継ぎ先未定']
    if key == 'maintenance':
        assert [r['設備ID'] for r in rows[:3]] == ['XX12345678','XX12345678','']
    if key in ['billing','all']:
        assert [r['金額（税込）'] for r in rows if r['金額（税込）']] == ['55000','110000']
        assert all(r['請求先']=='架空 候補' and r['顧客名（発電所の現所有者）']=='架空株式会社' and r['契約ID']=='21' for r in rows[:2])
    print('PASS', key, count, width)
