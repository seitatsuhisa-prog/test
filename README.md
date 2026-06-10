# 木取りレンズ — Kidori Lens

家具を**4方向（正面・背面・側面・上面）から撮影した写真**をもとに、
Claude Fable 5 のビジョン機能で以下を生成するWebアプリです。

- **使用材料の推定** — 部位ごとの樹種・材質を、木目や導管など写真上の根拠と確度つきで提示
- **金物・仕口の特定** — 丁番・スライドレール・ほぞ・ダボなどの構造要素
- **三面図（SVG）** — JIS第三角法に従った、推定寸法入りの正面図・側面図・平面図。SVGダウンロード可
- **職人の覚え書き** — 再現製作時の注意点や木取りのアドバイス

## 技術構成

| 層 | 技術 |
|---|---|
| 解析エンジン | Claude Fable 5 (`claude-fable-5`) — adaptive thinking + 構造化出力 (JSON Schema) |
| バックエンド | Python / FastAPI |
| フロントエンド | バニラ HTML / CSS / JS（ビルド不要） |

写真はブラウザ側で長辺 1456px に縮小してから送信されるため、通信量とトークン消費を抑えられます。

## セットアップ

```bash
pip install -r requirements.txt
export ANTHROPIC_API_KEY="sk-ant-..."
uvicorn app.main:app --reload
```

ブラウザで http://127.0.0.1:8000 を開き、4枚の写真を追加して「解析を始める」を押してください。
解析には1〜2分ほどかかります（高精度のため `effort: high` で動作します）。

## 環境変数

| 変数 | 必須 | 説明 |
|---|---|---|
| `ANTHROPIC_API_KEY` | ✅ | Anthropic API キー |
| `KIDORI_MODEL` | — | 使用モデルの上書き（既定: `claude-fable-5`） |

## API

### `POST /api/analyze`

```json
{
  "images": {
    "front": "data:image/jpeg;base64,...",
    "back":  "data:image/jpeg;base64,...",
    "side":  "data:image/jpeg;base64,...",
    "top":   "data:image/jpeg;base64,..."
  }
}
```

応答には `furniture_type` / `overall_dimensions` / `materials` / `hardware` /
`joinery` / `drawing_svg` / `craftsman_notes` が含まれます。

## 注意

材料・寸法は写真からの**推定**です。製作にあたっては実測・実物確認のうえご活用ください。
