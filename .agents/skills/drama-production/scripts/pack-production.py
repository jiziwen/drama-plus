"""在小李短剧导入预检通过后发布同批制作包 ZIP。"""

import argparse
import json
import os
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Optional
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, LargeZipFile, ZipFile


MAX_TOTAL_BYTES = 128 * 1024 * 1024


def import_preview(server: str, project: Optional[str], decisions: dict[str, str], packages: list[dict]) -> None:
    url = urlsplit(server)
    if (url.scheme not in ("http", "https") or url.hostname not in ("127.0.0.1", "localhost", "::1")
            or url.username is not None or url.path not in ("", "/") or url.query or url.fragment):
        raise ValueError("导入预检仅接受本机小李短剧服务地址，例如 http://127.0.0.1:5679。")

    body = {"packages": packages, "decisions": decisions}
    if project is not None:
        body["targetProjectId"] = project
    headers = {"Content-Type": "application/json"}
    cookie = os.environ.get("DRAMA_CODEX_PREVIEW_COOKIE")
    if cookie:
        if not cookie.isascii() or any(ord(char) < 32 or ord(char) == 127 for char in cookie):
            raise ValueError("预检会话无效，请提供本机小李短剧的有效会话。")
        headers["Cookie"] = cookie

    connection_type = HTTPSConnection if url.scheme == "https" else HTTPConnection
    connection = connection_type(url.hostname, url.port, timeout=30)
    try:
        connection.request("POST", "/api/v1/script-video/codex-import/preview",
                           json.dumps(body, ensure_ascii=False).encode("utf-8"), headers)
        response = connection.getresponse()
        if response.status == 401:
            raise ValueError("小李短剧要求登录。请提供已授权的本机会话后重试预检。")
        try:
            result = json.load(response)
        except ValueError as error:
            raise ValueError(f"小李短剧未返回有效的预检结果（HTTP {response.status}）。") from error
        if not 200 <= response.status < 300:
            if isinstance(result, dict):
                print(json.dumps({"canCommit": False, "message": result.get("message"),
                                  "issues": result.get("issues")}, ensure_ascii=False))
            raise ValueError(f"小李短剧导入预检失败（HTTP {response.status}）。")
    except (OSError, HTTPException) as error:
        raise ValueError(f"无法完成小李短剧导入预检：{error}") from error
    finally:
        connection.close()

    report = result.get("data") if isinstance(result, dict) else None
    if (not isinstance(report, dict) or type(report.get("canCommit")) is not bool
            or not isinstance(report.get("targetProjectId"), str) or not report["targetProjectId"]
            or not isinstance(report.get("issues"), list) or not isinstance(report.get("conflicts"), list)):
        raise ValueError("小李短剧预检响应缺少结果。")
    if project is not None and report["targetProjectId"] != project:
        raise ValueError("预检返回的目标项目与指定项目不一致。")
    issues = report["issues"]
    conflicts = report["conflicts"]
    if not all(isinstance(item, dict) for item in issues + conflicts):
        raise ValueError("小李短剧预检响应包含无效的错误或冲突记录。")
    can_commit = (report["canCommit"] and not any(item.get("severity") == "error" for item in issues)
                  and all(item.get("decision") in ("import", "keep") for item in conflicts))
    print(json.dumps({
        "canCommit": can_commit, "targetProjectId": report["targetProjectId"],
        "expectedRevision": report.get("expectedRevision"),
        "conflicts": [{key: item[key] for key in ("key", "label", "message", "decision") if key in item}
                      for item in conflicts],
        "issues": [item for item in issues if item.get("code") not in ("IMAGE_PENDING", "VOICE_PENDING")],
    }, ensure_ascii=False))
    if not can_commit:
        raise ValueError("请处理导入预检的全部错误与未解决冲突，然后重新打包。")


def pack_production(output: Path, files: list[Path], server: str, project: Optional[str], decisions: dict[str, str]) -> None:
    if output.suffix.lower() != ".zip":
        raise ValueError("输出文件须使用 .zip 扩展名。")
    if not 1 <= len(files) <= 2001:
        raise ValueError("每批须包含 1 至 2001 份制作包 JSON。")

    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix=".tmp", delete=False) as temporary:
        archive_path = Path(temporary.name)

    names = set()
    project_key = None
    with_assets = False
    episodes = set()
    total_bytes = 0
    packages = []
    try:
        with ZipFile(archive_path, "w", compression=ZIP_DEFLATED, allowZip64=False) as archive:
            for source in files:
                if source.suffix.lower() != ".json" or "\\" in source.name:
                    raise ValueError(f"请选择制作包 JSON 文件：{source}")
                name = source.name.casefold()
                if name in names:
                    raise ValueError(f"本批有重复的文件名：{source.name}")
                names.add(name)
                with source.open("rb") as stream:
                    data = stream.read(MAX_TOTAL_BYTES - total_bytes + 1)
                total_bytes += len(data)
                if total_bytes > MAX_TOTAL_BYTES:
                    raise ValueError("本批 JSON 合计超过 128 MiB，请分批打包。")
                try:
                    package = json.loads(data.decode("utf-8-sig"))
                except ValueError as error:
                    raise ValueError(f"无法读取 UTF-8 JSON：{source}") from error

                if not isinstance(package, dict) or package.get("kind") not in (
                    "codex-assets", "codex-storyboard"
                ):
                    raise ValueError(f"文件不是资产包或分镜包：{source}")
                key = package.get("projectKey")
                if not isinstance(key, str) or not key:
                    raise ValueError(f"制作包缺少项目编号：{source}")
                if project_key is None:
                    project_key = key
                elif key != project_key:
                    raise ValueError(f"本批制作包须来自同一个项目：{source}")

                if package["kind"] == "codex-assets":
                    if with_assets:
                        raise ValueError("每批最多包含一份项目资产 JSON。")
                    with_assets = True
                else:
                    episode_id = package.get("episodeId")
                    if not isinstance(episode_id, str) or not episode_id:
                        raise ValueError(f"分镜包缺少分集编号：{source}")
                    if episode_id in episodes:
                        raise ValueError(f"分集「{episode_id}」在本批重复。")
                    episodes.add(episode_id)
                archive.writestr(source.name, data)
                packages.append(package)

        import_preview(server, project, decisions, packages)
        archive_path.replace(output)
    finally:
        archive_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, help="本机小李短剧服务地址")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--project", help="已有目标项目 ID")
    target.add_argument("--new-project", action="store_true", help="让小李按来源编号新建或复用同来源项目")
    parser.add_argument("--decision", action="append", default=[], metavar="冲突编号=import|keep",
                        help="对已确认的冲突使用包内容或保留目标内容，可多次传入")
    parser.add_argument("output", type=Path, metavar="制作包.zip", help="要写入的交付 ZIP 路径")
    parser.add_argument("files", type=Path, nargs="+", metavar="制作包.json", help="本批实际交付的 JSON 文件")
    args = parser.parse_args()
    decisions = {}
    for choice in args.decision:
        key, _, value = choice.rpartition("=")
        if not args.project or not key or value not in ("import", "keep") or key in decisions:
            parser.error("请对已有目标项目提供唯一的冲突选择，格式为 --decision=冲突编号=import|keep。")
        decisions[key] = value
    try:
        pack_production(args.output, args.files, args.server, args.project, decisions)
    except (OSError, ValueError, LargeZipFile) as error:
        parser.exit(1, f"打包失败：{error}\n")
    print(args.output.resolve())


if __name__ == "__main__":
    main()
