"""Pre-ingestion upload checks. Inspects bytes only; never executes or extracts files."""
import io
import math
import re
import socket
import struct
import zipfile
from collections import Counter

TEXT_EXT = {"txt", "md", "csv", "json", "py", "java", "c", "cpp"}
MAGIC = {
    "pdf": b"%PDF-",
    "png": b"\x89PNG\r\n\x1a\n",
    "jpg": b"\xff\xd8\xff",
    "zip": b"PK",
    "docx": b"PK",
}
ALLOWED = TEXT_EXT | set(MAGIC)
EXECUTABLE_EXT = {"exe", "dll", "scr", "bat", "cmd", "ps1", "vbs", "js", "jar", "msi", "hta", "lnk"}
EXECUTABLE_MAGIC = (b"MZ", b"\x7fELF")
RANSOM_HINTS = [
    r"your files (have been|are) encrypted", r"bitcoin|monero", r"\.onion\b",
    r"decrypt(ion)? (key|tool)", r"pay(ment)? within \d+",
]
MAX_ZIP_TOTAL = 200 * 1024 * 1024
MAX_ZIP_FILES = 2000


def _entropy(data: bytes) -> float:
    n = len(data)
    return -sum(c / n * math.log2(c / n) for c in Counter(data).values())


def _check_zip(data, ext, block):
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
    except Exception:
        block.append("Archive is corrupt or encrypted as a whole")
        return
    if len(infos) > MAX_ZIP_FILES or sum(i.file_size for i in infos) > MAX_ZIP_TOTAL:
        block.append("Possible zip bomb")
    if any(i.flag_bits & 0x1 for i in infos):
        block.append("Password-protected archive cannot be inspected")
    if any(i.filename.rsplit(".", 1)[-1].lower() in EXECUTABLE_EXT for i in infos):
        block.append("Archive contains an executable or script")
    if ext == "docx":
        names = {i.filename for i in infos}
        if "word/document.xml" not in names:
            block.append("Not a real Word document")
        if "word/vbaProject.bin" in names:
            block.append("Document contains macros")


def _clamav(data, host, port):
    """Returns clamd's reply using its INSTREAM protocol."""
    with socket.create_connection((host, port), timeout=15) as s:
        s.sendall(b"zINSTREAM\0")
        for i in range(0, len(data), 65536):
            chunk = data[i:i + 65536]
            s.sendall(struct.pack("!I", len(chunk)) + chunk)
        s.sendall(struct.pack("!I", 0))
        reply = b""
        while not reply.endswith(b"\0"):
            part = s.recv(4096)
            if not part:
                break
            reply += part
    return reply.rstrip(b"\0").decode(errors="replace")


def scan_upload(filename: str, data: bytes, clamav=None) -> dict:
    """verdict is 'block', 'review' or 'allow'. clamav is an optional (host, port)."""
    block, review = [], []
    parts = filename.lower().split(".")
    ext = parts[-1] if len(parts) > 1 else ""

    if ext not in ALLOWED:
        block.append(f"File type '.{ext}' is not allowed")
    if any(p in EXECUTABLE_EXT for p in parts[1:-1]):
        block.append("Disguised double extension")
    if data.startswith(EXECUTABLE_MAGIC):
        block.append("File is a program")
    if ext in MAGIC and not data.startswith(MAGIC[ext]):
        block.append("Content does not match extension (possibly encrypted)")
    elif ext in ("zip", "docx"):
        _check_zip(data, ext, block)

    if ext in TEXT_EXT:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            block.append("Text file holds binary data (possibly encrypted)")
        else:
            if "\x00" in text:
                block.append("Text file holds binary data")
            if len(data) >= 1024 and _entropy(data) > 7.2:
                block.append("Randomness too high for text (possibly encrypted)")
            if sum(bool(re.search(p, text, re.I)) for p in RANSOM_HINTS) >= 2:
                review.append("Reads like a ransom note")

    if clamav:
        try:
            reply = _clamav(data, *clamav)
            if reply.endswith("FOUND"):
                block.append(f"ClamAV: {reply}")
            elif not reply.endswith("OK"):
                review.append("Antivirus could not scan the file")
        except OSError:
            review.append("Antivirus is unavailable")

    verdict = "block" if block else "review" if review else "allow"
    return {"verdict": verdict, "reasons": block + review}
