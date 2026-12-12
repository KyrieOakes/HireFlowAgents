"""从岗位文件提取可修改的文本。文件仅在本机处理，不保存、不直接传给模型。"""

import re
import shutil
import subprocess
import sys
from pathlib import Path
from threading import BoundedSemaphore

import pymupdf

MAX_BYTES = 10 * 1024 * 1024
MAX_CHARS = 20000
MAX_PAGES = 10
MAX_PIXELS = 24_000_000
# 避免并发渲染多张大图，也让 PyMuPDF 的文档操作依次执行。
_READER = BoundedSemaphore(1)


class DocumentError(ValueError):
    """适合直接提示用户的导入错误，不能暴露底层进程输出或本机路径。"""


def _check_dimensions(content: bytes, suffix: str) -> None:
    """检查原图而非压缩后的体积，避免把超大图交给识别进程。"""
    with pymupdf.open(stream=content, filetype=suffix.lstrip(".")) as image:
        info = image[0].get_image_info()
        if not info or not 0 < info[0]["width"] * info[0]["height"] <= MAX_PIXELS:
            raise DocumentError("截图像素过大或已损坏，请裁剪后重新上传。")


def _read_image(content: bytes) -> str:
    """优先使用 macOS 自带的 Vision。容器用带简中和英文词库的 Tesseract。"""
    commands = []
    if sys.platform == "darwin" and shutil.which("swift"):
        commands.append(["/usr/bin/swift", str(Path(__file__).with_name("job_ocr.swift"))])
    if shutil.which("tesseract"):
        commands.append(["tesseract", "stdin", "stdout", "-l", "chi_sim+eng"])
    for command in commands:
        try:
            run = subprocess.run(
                command, input=content, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                check=False, timeout=40,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if run.returncode == 0:
            return run.stdout.decode("utf-8", "replace").strip()
        if command[0].endswith("swift") and run.returncode == 2:
            raise DocumentError("图片过大或已损坏，请裁剪后重新上传。")
    raise DocumentError("本机文字识别不可用。请粘贴岗位原文，或安装支持中英文的 Tesseract 后重试。")


def _read_pdf(content: bytes) -> tuple[list[str], list[int]]:
    """先读文字层。扫描页单独转图，避免只读到文档中的部分文字。"""
    pages, scanned = [], []
    with pymupdf.open(stream=content, filetype="pdf") as pdf:
        if pdf.needs_pass:
            raise DocumentError("PDF 已加密，请解锁后再上传。")
        if not 1 <= pdf.page_count <= MAX_PAGES:
            raise DocumentError(f"请上传 1 至 {MAX_PAGES} 页的岗位 PDF。")
        for number, page in enumerate(pdf, 1):
            text = page.get_text("text", sort=True).strip()
            # 含水印、页码的扫描件不能只提取到一两个字符。无图的空白页直接跳过。
            bad = not re.search(r"[\u3400-\u9fffA-Za-z0-9]", text) or text.count("\ufffd") > len(text) / 8
            if bad or (len(text) < 30 and page.get_images()):
                side = max(page.rect.width, page.rect.height)
                if not 0 < side < 100000:
                    raise DocumentError(f"第 {number} 页的尺寸异常，请重新导出 PDF。")
                zoom = min(2.5, 2800 / side)
                pixels = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
                if not pixels.is_monochrome or page.get_images() or page.get_drawings():
                    scanned.append(number)
                    text = _read_image(pixels.tobytes("png"))
                    if not text:
                        raise DocumentError(f"第 {number} 页未识别出文字，请检查 PDF 或改为粘贴。")
            pages.append(text)
            if sum(map(len, pages)) > MAX_CHARS:
                raise DocumentError("岗位文字超过 2 万字，请只上传一个岗位。")
    return pages, scanned


def extract_job(filename: str, content: bytes) -> dict:
    """检查体积和文件头后返回整份岗位文字、页数及使用 OCR 的页码。"""
    if not content or len(content) > MAX_BYTES:
        raise DocumentError("文件为空或超过 10 MB，请更换文件。")
    suffix = Path(filename).suffix.lower()
    signatures = {".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff", ".pdf": b"%PDF-"}
    if suffix not in signatures or not content.startswith(signatures[suffix]):
        raise DocumentError("请上传格式正确的 PDF、PNG 或 JPG 文件。")
    if not _READER.acquire(timeout=2):
        raise DocumentError("正在识别另一份岗位，请稍后重试。")
    try:
        if suffix == ".pdf":
            pages, scanned = _read_pdf(content)
        else:
            _check_dimensions(content, suffix)
            pages, scanned = [_read_image(content)], [1]
    except DocumentError:
        raise
    except Exception as exc:
        raise DocumentError("无法读取文件，请检查文件是否完整或直接粘贴文字。") from exc
    finally:
        _READER.release()
    text = "\n\n".join(p for p in pages if p).replace("\x00", "").strip()
    if not re.search(r"[\u3400-\u9fffA-Za-z0-9]", text):
        raise DocumentError("没有识别出岗位文字，请上传清晰截图或直接粘贴。")
    if len(text) > MAX_CHARS:
        raise DocumentError("岗位文字超过 2 万字，请只上传一个岗位。")
    return {"text": text, "pages": len(pages), "ocr_pages": scanned}
