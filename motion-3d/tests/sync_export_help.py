# -*- coding: utf-8 -*-
u"""Maya の書き出しスクリプトに入っている図解つきヘルプ（HTML）を、maya/export_help.html と同じにする。

  maya/export_help.html                  … 元（ここを直す）
  maya/motioncheck3d_export.py の HELP_HTML … 写し（「図解つきのヘルプをブラウザで開く」で一時フォルダに書き出す中身）

使い方（motion-3d フォルダで）
  python3 tests/sync_export_help.py           同じかどうかを確かめる（違えば終了コード 1）
  python3 tests/sync_export_help.py --write   export_help.html の中身を、スクリプトに入れ直す

tests フォルダは、サイトには載りません（ルートの .assetsignore の「tests」）。
"""
from __future__ import print_function

import io
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
HTML = os.path.join(HERE, '..', 'maya', 'export_help.html')
SCRIPT = os.path.join(HERE, '..', 'maya', 'motioncheck3d_export.py')
BEGIN = u"HELP_HTML = r'''"
END = u"'''  # HELP_HTML の終わり\n"


def main(argv):
    with io.open(HTML, encoding='utf-8', newline='') as f:
        html = f.read()
    with io.open(SCRIPT, encoding='utf-8', newline='') as f:
        script = f.read()
    # 生の文字列（r'''…'''）に入れるので、入れられない書き方が無いことを確かめる
    if u"'''" in html or html.endswith(u'\\') or u'\r' in html:
        print(u"export_help.html に、''' ・末尾のバックスラッシュ・CR のどれかがあります。スクリプトに入れられません。")
        return 1
    if script.count(BEGIN) != 1 or script.count(END) != 1:
        print(u'スクリプトに HELP_HTML の始まり / 終わりの目印が見つかりません。')
        return 1
    start = script.index(BEGIN) + len(BEGIN)
    end = script.index(END)
    if script[start:end] == html:
        print(u'同じです（{0} 文字）。'.format(len(html)))
        return 0
    if '--write' not in argv:
        print(u'違います。python3 tests/sync_export_help.py --write で入れ直してください。')
        return 1
    with io.open(SCRIPT, 'w', encoding='utf-8', newline='') as f:
        f.write(script[:start] + html + script[end:])
    print(u'スクリプトの HELP_HTML を入れ直しました（{0} 文字）。'.format(len(html)))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
