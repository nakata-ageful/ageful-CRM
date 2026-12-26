"""Run with the output directory of tests/export-screen.cjs."""
import csv
import sys
from pathlib import Path

root = Path(sys.argv[1])
sizes = dict(projects=(3,9), combined=(7,14), customers=(3,6), contracts=(3,12),
             prospects=(2,11), maintenance=(3,10), periodic=(1,9))
for key, (count, width) in sizes.items():
    desktop = (root / (key+'1440.csv')).read_bytes()
    assert desktop == (root / (key+'390.csv')).read_bytes()
    assert desktop.startswith(b'\xef\xbb\xbf') and b'MUST_NOT_EXPORT' not in desktop
    with (root / (key+'1440.csv')).open(encoding='utf-8-sig', newline='') as stream:
        headers, *body = csv.reader(stream, strict=True)
    assert len(body) == count and len(headers) == len(set(headers)) == width, key
    assert all(len(line) == width for line in body)
    assert all('■' not in h and h for h in headers)
    rows = [dict(zip(headers, r)) for r in body]
    if key == 'projects':
        assert rows[0]['発電所名'] == '架空,発電所「南」'
        assert rows[0]['住所'] == 'テスト町"西"\n２番地'
        assert [r['顧客名'] for r in rows] == ['架空株式会社', '架空株式会社', '']
    if key == 'combined':
        assert [(r['発電所ID'], r['契約ID'], r['顧客ID']) for r in rows] == [
            ('11','21','1'), ('11','22','1'), ('','23',''), ('12','','1'),
            ('13','',''), ('','','2'), ('','','3')]
        assert rows[1]['契約の保管区分'] == '保管済み' and rows[2]['契約の発電所ID'] == '99'
    if key == 'prospects':
        assert rows[0]['現在の所有者名'] == '架空株式会社'
        assert [r['見込み顧客名'] for r in rows] == ['架空 候補','引継ぎ先未定']
    if key == 'maintenance':
        assert [r['発電所ID'] for r in rows] == ['11','11','']
    print('PASS', key, count, width)
