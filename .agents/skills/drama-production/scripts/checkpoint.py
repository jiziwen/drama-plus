"""记录创作工作目录中各单元的输入、依赖、产物与完成状态。"""

import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import uuid


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


class Ledger:
    def __init__(self, workdir, db):
        self.workdir = workdir
        self.db = db
        self.units = {key: json.loads(doc) for key, doc in db.execute("SELECT key, doc FROM units")}
        self.hashes = {}
        self.states = {}

    def files(self, names):
        result = {}
        for name in names:
            path = (self.workdir / name).resolve()
            if not path.is_relative_to(self.workdir) or not path.is_file():
                raise ValueError(f"文件缺失或不在工作目录内：{name}")
            relative = path.relative_to(self.workdir).as_posix()
            if relative not in self.hashes:
                digest = hashlib.sha256()
                with path.open("rb") as stream:
                    for chunk in iter(lambda: stream.read(65536), b""):
                        digest.update(chunk)
                self.hashes[relative] = digest.hexdigest()
            result[relative] = self.hashes[relative]
        return result

    def state(self, key):
        if key in self.states:
            return self.states[key]
        unit = self.units.get(key)
        if unit is None:
            return "未开始"
        if unit.get("token"):
            return "进行中"
        try:
            self.verify_inputs(unit)
            if self.files(unit["outputs"]) != unit["outputs"]:
                raise ValueError("产物已变化")
            result = "已完成"
        except (OSError, ValueError) as err:
            result = f"需重做：{err}"
        self.states[key] = result
        return result

    def dependencies(self, keys):
        outputs = {}
        for key in keys:
            if self.state(key) != "已完成":
                raise ValueError(f"前置单元未就绪：{key}")
            outputs[key] = self.units[key]["outputs"]
        return outputs

    def verify_inputs(self, unit):
        if self.files(unit["inputs"]) != unit["inputs"]:
            raise ValueError("输入文件已变化")
        if self.dependencies(unit["after"]) != unit["after"]:
            raise ValueError("前置产物已变化")

    def begin(self, args):
        if not args.input and not args.after:
            raise ValueError("至少声明一个输入文件或前置单元")
        pending = list(args.after)
        visited = set()
        while pending:
            key = pending.pop()
            if key == args.unit:
                raise ValueError("单元依赖成环")
            if key not in visited:
                visited.add(key)
                pending.extend(self.units.get(key, {}).get("after", {}))
        token = uuid.uuid4().hex
        self.save(args.unit, {"inputs": self.files(args.input),
                              "after": self.dependencies(args.after), "token": token})
        return {"单元": args.unit, "批次号": token}

    def finish(self, args):
        unit = self.units.get(args.unit)
        if not unit or unit.get("token") != args.token:
            raise ValueError("批次号已失效，请检查是否已重新派工")
        self.verify_inputs(unit)
        unit["outputs"] = self.files(args.output)
        del unit["token"]
        self.save(args.unit, unit)
        return {"单元": args.unit, "状态": "已完成", "产物": list(unit["outputs"])}

    def save(self, key, unit):
        self.db.execute("INSERT OR REPLACE INTO units(key, doc) VALUES (?, ?)", (key, encoded(unit)))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--workdir", type=Path, required=True, help="制作工作目录")
    commands = cli.add_subparsers(dest="command", required=True)
    begin = commands.add_parser("begin", help="开始或重新派发一个单元")
    begin.add_argument("unit")
    begin.add_argument("--input", action="append", default=[], help="实际读取的本地输入，可重复")
    begin.add_argument("--after", action="append", default=[], help="已完成的前置单元，可重复")
    finish = commands.add_parser("finish", help="校验输入与批次号，登记实际产物")
    finish.add_argument("unit")
    finish.add_argument("--token", required=True)
    finish.add_argument("--output", action="append", required=True, help="实际完成的文件，可重复")
    status = commands.add_parser("status", help="重新核验输入、前置及产物，可只查指定单元")
    status.add_argument("units", nargs="*")
    args = cli.parse_args()
    workdir = args.workdir.resolve(strict=True)
    if not workdir.is_dir():
        raise ValueError("制作工作目录不存在")
    directory = workdir / ".drama-production"
    path = directory / "checkpoints.sqlite3"
    if not path.resolve().is_relative_to(workdir):
        raise ValueError("断点路径超出制作工作目录")
    if args.command == "status" and not path.exists():
        print(encoded({key: "未开始" for key in args.units}))
        return
    directory.mkdir(exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("BEGIN" if args.command == "status" else "BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS units(key TEXT PRIMARY KEY, doc TEXT NOT NULL)")
        ledger = Ledger(workdir, db)
        if args.command == "begin":
            result = ledger.begin(args)
        elif args.command == "finish":
            result = ledger.finish(args)
        else:
            result = {key: ledger.state(key) for key in args.units or sorted(ledger.units)}
    print(encoded(result))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        sys.exit(str(error))
