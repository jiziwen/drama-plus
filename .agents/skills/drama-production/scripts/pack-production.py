"""把已校验的同批制作包 JSON 原样装进一个 ZIP。"""

import argparse
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, LargeZipFile, ZipFile


MAX_TOTAL_BYTES = 128 * 1024 * 1024


def pack_production(output: Path, files: list[Path]) -> None:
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

        archive_path.replace(output)
    finally:
        archive_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, metavar="制作包.zip", help="要写入的交付 ZIP 路径")
    parser.add_argument("files", type=Path, nargs="+", metavar="制作包.json", help="本批实际交付的 JSON 文件")
    args = parser.parse_args()
    try:
        pack_production(args.output, args.files)
    except (OSError, ValueError, LargeZipFile) as error:
        parser.exit(1, f"打包失败：{error}\n")
    print(args.output.resolve())


if __name__ == "__main__":
    main()
