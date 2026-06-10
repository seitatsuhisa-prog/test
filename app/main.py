"""木取りレンズ — 家具写真から材料提示と図面を生成するアプリ.

4方向（正面・背面・側面・上面）の家具写真を Claude Fable 5 のビジョン機能で解析し、
使用材料の推定と JIS 第三角法の三面図（SVG）を返す。
"""

import base64
import binascii
import json
import logging
import os
import re

import anthropic
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

logger = logging.getLogger("kidori")
logging.basicConfig(level=logging.INFO)

app = FastAPI(title="木取りレンズ — Kidori Lens")

client = anthropic.Anthropic()

MODEL = os.environ.get("KIDORI_MODEL", "claude-fable-5")

DIRECTIONS = {
    "front": "正面",
    "back": "背面",
    "side": "側面",
    "top": "上面",
}

ALLOWED_MEDIA_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}

DATA_URL_RE = re.compile(r"^data:(image/[a-z+.-]+);base64,(.+)$", re.DOTALL)

SYSTEM_PROMPT = """\
あなたは40年の経験を持つ熟練の家具職人であり、家具設計士でもあります。
無垢材・突板・合板の見分け、樹種の同定（木目・導管・色味・経年変化から）、
仕口・継手の判別、金物・塗装の知識に精通しています。

ユーザーは家具を4方向（正面・背面・側面・上面）から撮影した写真を提示します。
写真を注意深く観察し、以下を行ってください。

1. 家具の種別と様式の特定
2. 全体寸法の推定（写真に写る既知サイズの手がかり — 床板、コンセント、引手などを根拠に。
   根拠が乏しい場合は一般的な規格寸法を基準にし、その旨を basis に明記する）
3. 部位ごとの材料推定 — 樹種または材質を、写真から読み取れる根拠（木目の特徴、導管の
   見え方、エッジの積層、色味など）とともに提示。断定できない場合は候補を併記し、
   confidence を正直に付ける
4. 金物（丁番、スライドレール、引手、ビスなど）の特定
5. 仕口・継手・構造の推定（ダボ、ビスケット、ほぞ、アリ組、フィンガージョイントなど）
6. 三面図の作成 — drawing_svg に完全な SVG を出力する

三面図 SVG の要件:
- JIS 第三角法に従い、正面図（左下）・側面図（右下）・平面図（左上）を配置する
- viewBox="0 0 1200 850"、背景は白 (#FFFFFF)、外形線は黒 1.5px、寸法線は 0.75px
- 推定寸法を寸法線・寸法補助線・矢印付きで mm 単位で記入する
- 各図の下に「正面図」「側面図」「平面図」のラベルを付ける
- 棚板・引出し・脚など主要な内部構造は破線または実線で表現する
- フォント指定は font-family="sans-serif" のみとし、外部リソースを参照しない
- 右下に図面タイトル欄（品名・推定縮尺・単位 mm）を設ける

職人が見て恥ずかしくない、実務に耐える誠実な図面と分析を心がけてください。
推測は推測と明示し、確信のあることだけを断定してください。
"""

OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "furniture_type": {
            "type": "string",
            "description": "家具の種別（例: チェスト、ダイニングテーブル）",
        },
        "style_notes": {
            "type": "string",
            "description": "様式・デザインの特徴（1〜3文）",
        },
        "overall_dimensions": {
            "type": "object",
            "properties": {
                "width_mm": {"type": "number"},
                "depth_mm": {"type": "number"},
                "height_mm": {"type": "number"},
                "basis": {
                    "type": "string",
                    "description": "寸法推定の根拠",
                },
            },
            "required": ["width_mm", "depth_mm", "height_mm", "basis"],
            "additionalProperties": False,
        },
        "materials": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "part": {"type": "string", "description": "部位（例: 天板、側板）"},
                    "material": {"type": "string", "description": "推定材料・樹種"},
                    "confidence": {"type": "string", "enum": ["高", "中", "低"]},
                    "evidence": {"type": "string", "description": "写真から読み取れる根拠"},
                    "finish": {"type": "string", "description": "推定塗装・仕上げ"},
                },
                "required": ["part", "material", "confidence", "evidence", "finish"],
                "additionalProperties": False,
            },
        },
        "hardware": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "location": {"type": "string"},
                    "notes": {"type": "string"},
                },
                "required": ["name", "location", "notes"],
                "additionalProperties": False,
            },
        },
        "joinery": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "technique": {"type": "string"},
                    "location": {"type": "string"},
                    "notes": {"type": "string"},
                },
                "required": ["technique", "location", "notes"],
                "additionalProperties": False,
            },
        },
        "drawing_svg": {
            "type": "string",
            "description": "三面図の完全な SVG マークアップ",
        },
        "craftsman_notes": {
            "type": "string",
            "description": "職人向けの所見（再現製作時の注意点、木取りのアドバイスなど）",
        },
    },
    "required": [
        "furniture_type",
        "style_notes",
        "overall_dimensions",
        "materials",
        "hardware",
        "joinery",
        "drawing_svg",
        "craftsman_notes",
    ],
    "additionalProperties": False,
}


class AnalyzeRequest(BaseModel):
    images: dict[str, str]


def parse_data_url(data_url: str) -> tuple[str, str]:
    m = DATA_URL_RE.match(data_url)
    if not m:
        raise HTTPException(status_code=400, detail="画像データの形式が不正です（data URL を送信してください）")
    media_type, b64 = m.group(1), m.group(2)
    if media_type not in ALLOWED_MEDIA_TYPES:
        raise HTTPException(status_code=400, detail=f"非対応の画像形式です: {media_type}")
    try:
        base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="画像データのデコードに失敗しました")
    return media_type, b64


@app.post("/api/analyze")
def analyze(req: AnalyzeRequest):
    missing = [jp for key, jp in DIRECTIONS.items() if key not in req.images]
    if missing:
        raise HTTPException(status_code=400, detail=f"写真が不足しています: {'、'.join(missing)}")

    content = []
    for key, jp in DIRECTIONS.items():
        media_type, b64 = parse_data_url(req.images[key])
        content.append({"type": "text", "text": f"【{jp}からの写真】"})
        content.append({
            "type": "image",
            "source": {"type": "base64", "media_type": media_type, "data": b64},
        })
    content.append({
        "type": "text",
        "text": "この家具を解析し、材料の提示と三面図を作成してください。",
    })

    try:
        with client.messages.stream(
            model=MODEL,
            max_tokens=64000,
            system=SYSTEM_PROMPT,
            thinking={"type": "adaptive"},
            output_config={
                "effort": "high",
                "format": {"type": "json_schema", "schema": OUTPUT_SCHEMA},
            },
            messages=[{"role": "user", "content": content}],
        ) as stream:
            message = stream.get_final_message()
    except anthropic.AuthenticationError:
        raise HTTPException(status_code=500, detail="ANTHROPIC_API_KEY が未設定か無効です")
    except anthropic.RateLimitError:
        raise HTTPException(status_code=429, detail="API のレート制限に達しました。少し待って再試行してください")
    except anthropic.APIStatusError as e:
        logger.error("Anthropic API error: %s", e)
        raise HTTPException(status_code=502, detail=f"解析に失敗しました（API エラー: {e.status_code}）")

    if message.stop_reason == "refusal":
        raise HTTPException(status_code=422, detail="この画像は解析できませんでした。家具の写真をご利用ください")
    if message.stop_reason == "max_tokens":
        raise HTTPException(status_code=502, detail="出力が長すぎて途中で打ち切られました。再試行してください")

    text = next((b.text for b in message.content if b.type == "text"), None)
    if text is None:
        raise HTTPException(status_code=502, detail="解析結果を取得できませんでした")

    try:
        result = json.loads(text)
    except json.JSONDecodeError:
        logger.error("Invalid JSON from model: %.500s", text)
        raise HTTPException(status_code=502, detail="解析結果の解釈に失敗しました。再試行してください")

    result["model"] = message.model
    result["usage"] = {
        "input_tokens": message.usage.input_tokens,
        "output_tokens": message.usage.output_tokens,
    }
    return result


@app.get("/")
def index():
    return FileResponse(os.path.join(os.path.dirname(__file__), "static", "index.html"))


app.mount("/static", StaticFiles(directory=os.path.join(os.path.dirname(__file__), "static")), name="static")
