"""只接受已挂载且可读的媒体目录。重挂后已有应用实例必须重新绑定。"""
import os
import subprocess
import time
from pathlib import Path


def main():
    base = Path(__file__).resolve().parents[1]
    view = base / "live-view"
    for _ in range(100):
        if os.path.ismount(view) and (view / "videos").is_dir() and (view / "uploads").is_dir():
            break
        time.sleep(0.2)
    else:
        raise SystemExit("媒体目录未就绪")
    if not (base / "bound").is_file():
        return
    # 正常开机由容器原有重启策略接管。只有确认属于本项目并且挂载已失效才重绑。
    app = "drama-plus-private-app-1"
    state = subprocess.run(["docker", "inspect", "-f", "{{.State.Running}}", app], capture_output=True)
    if state.returncode or state.stdout.strip() != b"true":
        return
    points = subprocess.check_output(["docker", "inspect", "-f",
        '{{range .Mounts}}{{if eq .Destination "/app/data/static"}}{{.Source}}{{end}}{{end}}', app], text=True)
    if points.strip() != str(view):
        return
    test = subprocess.run(["docker", "exec", app, "stat", "-c", "%d", "/app/data/static"],
                          capture_output=True, timeout=10)
    if not test.returncode and test.stdout.strip() == str(view.stat().st_dev).encode():
        return
    subprocess.run(["docker", "restart", "-t", "45", app], check=True, timeout=65)


if __name__ == "__main__":
    main()
