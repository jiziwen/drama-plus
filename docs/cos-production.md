# 小李短剧 COS 生产记录与恢复手册

2026 年 12 月 13 日 22 时 33 分（北京时间），成都站点已切到私有轻量对象存储。原镜像、业务库、项目分组、网站域名和站内媒体地址保持不变。切换窗口停写约 35 秒。历史方案见[迁移计划](cos-media-migration-plan.md)和[演练记录](cos-media-migration-runbook.md)。

## 本次结果

| 范围 | 已核实的结果 |
| --- | --- |
| 全部线上静态媒体 | 25,469 个文件，71,796,284,732 字节。逐一从 COS 完整读回，与源文件的 SHA-256 和大小一致。切换前复核源清单，无增量遗漏或冲突。 |
| 各分组和旧库 | 当前工作区 5 条项目记录、534 集，旧工作区 2 条、155 集，保留原归属。主库及两套工作区检查到的 12,847 个不同站内媒体路径无缺件。旧库独立保留，不合并到首页。 |
| 发布备份 | 在隔离目录校验旧备份的 5 个数据库，另从 COS 恢复了 25 个清单样本并复核摘要。旧备份内 25,047 件媒体均与原件、COS 回读相符，无独有件。只移除这批重复件，合计 70,328,276,637 字节，保留其余内容和恢复清单。 |
| 线上验收 | 实测原图、旧视频、音频及成片的读取。调用正式应用接口上传图片、视频和音频，再下载比对并验证 206。含衍生图共新增 5 个对象，逐一从私有桶直接读回校验。模型用签名地址支持 HEAD 和分段读取，篡改签名返回 404，网关拒绝匿名媒体访问。 |
| 隔离验收 | 用同版本应用、独立数据库和合成样例实际完成单段及双段拼接，核对视频和音轨，重挂媒体卷后重新读取。未在生产项目中发起付费生成，也未代登录用户账号逐页点击。 |
| 验收时状态 | 根盘使用率从 98% 降至 61%，可用空间约从 4.3 GiB 增至 67 GiB。切换前的 66.87 GiB 原件已移出站点，仅供回退。5 张反馈截图仍在主库，继续按反馈权限读取。 |

22 时 47 分再次只读检查，应用健康，媒体服务正常，二者重启计数均为 0。宿主机与容器所见设备相同，目录库含 25,474 个有效文件。`pending`、全部 `node.stage` 非空记录、磁盘暂存件均为 0。切换以来未记录媒体访问异常。下文的旧备份清单预检已在服务器上用独立摘要复验通过。

本次上线保留原应用镜像。其后在本地补充的参考图并发写入修复、脚本打包与发布检查、快照隔离件检查尚未随新版本发布。

## 读写关系

下文以 `D=/var/lib/drama-plus-cos-20261213` 表示宿主机私有目录。站点在 `/opt/drama-plus`。服务、目录库和凭据均由宿主机管理员维护。

1. 网站、脚本和模型沿用原有接口与鉴权。业务库保留 `static/…` 引用，浏览器仍访问本站。应用处理下载与分段播放，服务器公网出口仍计入服务器用量。
2. [媒体服务](../scripts/deploy/cos_volume/drama-plus-media.service)使用 [FUSE](../scripts/deploy/cos_volume/volume.py) 在 `$D/live-view` 提供目录。[Compose 覆盖文件](../scripts/deploy/cos_volume/compose.override.yaml)将其绑定到容器 `/app/data/static`。宿主机 `/opt/drama-plus/data/static` 是空的底层目录，不能在这里导入、验证或恢复文件。
3. [目录库](../scripts/deploy/cos_volume/catalog.py)位于 `$D/live-state/catalog.sqlite3`。原对象键为 `prod/server/static/<原相对路径>`，新增对象使用 `prod/server/static/_objects/<随机编号>`。**新增文件需要目录库才能由站内路径定位。每次备份必须包含它。** 不得用初始清单重建现用索引。
4. 上传、生成、配音、提帧和拼接等写入该目录的正式结果，在文件刷新或临时文件改为正式名称时上传，整件回读校验后登记。运行中仍需暂存空间及计算资源。异常写入可能保留在 `$D/live-state/stage/` 和 `pending` 表中，禁止按年龄清理。单次对象写入上限为 5 GiB，业务接口自身可能更低。未接入分块上传。
5. [内网传输](../scripts/deploy/cos_volume/store.py)使用成都内网和 TLS，固定了本次验证过的内网地址。不可达时先排查内网解析、证书和授权。不得自动转公网或开启公开读。程序身份只允许指定前缀的查询、读取和防覆盖上传。逻辑删除不会释放桶空间，需关注总占用。仅宿主服务读取受限配置，应用容器不持有密钥。不要同时启用 `MEDIA_COS_MIRROR` 或 `MEDIA_COS_READ_FALLBACK`。

## 发布前后检查

在宿主机管理员终端执行。以下检查不写入媒体，最后一行也可追加 `--static-path` 和一个已知站内路径检查读取。开启 `--upload` 会留存样例。

```bash
cd /opt/drama-plus
D=/var/lib/drama-plus-cos-20261213
systemctl is-active drama-plus-media.service
test -f "$D/bound" && cmp "$D/bin/compose.override.yaml" compose.override.yaml
mountpoint "$D/live-view"
stat -f -c %t "$D/live-view"
stat -c %d "$D/live-view"
docker compose exec -T app stat -c %d /app/data/static
python3 -IB "$D/bin/smoke.py"
```

服务应为 active，文件系统类型为 `65735546`，两个设备编号相同。重挂后容器可能仍绑定旧设备，须在应用重新绑定后复查。健康接口成功本身无法证明可读取 COS。另抽查老剧和最新素材，确认访问权限、下载与视频拖动。

- 保留 `compose.override.yaml`、`$D/bound`、媒体服务、私有依赖、配置和目录库。使用显式文件参数时必须包含 `-f compose.yaml -f compose.override.yaml`。应用容器启动前会检查挂载。仓库的[私有启动脚本](../scripts/deploy/start-private.sh)新增了发布检查，外部发布工具仍需独立核对。
- 普通发布无需打包容器中的媒体目录、`live-view`、`rollback-static` 或整份运行目录。不能仅依靠镜像、宿主机的 `data/` 或原有发布备份恢复现网。数据库、签名材料、网关、运行配置、外部卷和 CLI 账号状态需按各自权限单独保全。
- 本批次的 `copy.py` 和 `cutover.py` 仅用于首次切换，**不要重跑**。如应用版本有问题，优先退回兼容同一挂载和数据库的镜像，继续保留最新数据。禁止清空底层目录后绕过挂载启动。

## 六库恢复点

切换前的 `$D/precut/` 含已独立复验的五库。切换后另存了 `$D/acceptance-index/catalog.sqlite3`，完整性检查通过，验收时有 25,474 个文件，无待交付记录。这两个时间点不能当作同批六库快照。现有副本存放在同一台服务器，尚未启用自动异地备份或轮换。

后续使用仓库的[快照工具](../scripts/deploy/cos_volume/db_snapshot.py)，仓库版本增加了对隔离记录、待提交记录和暂存目录的拦截。宿主机留存的是本次切换版本，使用前先核对版本并人工核查这些项目。五个业务库为主库以及 `storyboards`、`projects` 各自的工作区库和队列库。第六个为媒体目录库。使用已存在的私有备份父目录和全新批次名，先只读预检。

```bash
D=/var/lib/drama-plus-cos-20261213
OUT="$D/snapshot-$(date -u +%Y%m%dT%H%M%SZ)"
args=(--data /opt/drama-plus/data --catalog "$D/live-state/catalog.sqlite3" --out "$OUT" --reserve-mib 4096)
python3 -IB "$D/bin/db_snapshot.py" "${args[@]}"
```

确认六个库、空间足够、无活动任务。核实所有 `node.stage`、`pending` 及暂存目录，包括隔离件。发现遗留时先保护目录库与暂存原件，逐项核实后处理。不要为了通过检查删除残件。在获准维护窗口内依次停应用、确认上传排空、停媒体服务和其他写入者，再执行以下命令。将返回的 `manifestSha256` 独立记录，用该值设置 `PIN`。

```bash
python3 -IB "$D/bin/db_snapshot.py" "${args[@]}" --stopped
python3 -IB "$D/bin/db_snapshot.py" --verify "$OUT" --manifest-sha256 "${PIN:?需独立记录的摘要}"
```

验收应为六库且摘要匹配。无论快照是否成功，保留原库，先恢复媒体服务并检查挂载，再恢复应用和校验读写。失败批次隔离保留。快照含敏感信息，工具本身不加密、不传云、不自动停启应用。

恢复时在隔离主机还原同批五个业务库及相对层级，把第六库放回独立的 `live-state/catalog.sqlite3`，为无暂存件的干净快照准备管理员专用的空 `stage/`、挂载点和锁目录。恢复受限身份、服务和相容依赖，核实静态路径对应的对象、字节数及摘要，再核查分组、在途任务和切换后的变更。演练禁用真实任务和生产写入。若必须退回本地，先按最新目录库完整导出和校验新增及变更对象，不能直接换回 `rollback-static` 或切换前五库。

## 仅恢复旧版发布备份中的媒体

原 `fabu-c0038a69dff4` 发布备份内留有 `RESTORE-MEDIA.txt`、`media-verified.jsonl` 和[恢复工具](../scripts/deploy/cos_restore_media.py)。清单同时保存在 `$D/verified.jsonl`，清理记录为 `$D/released-backup-media.jsonl`。在独立存储上为 `TARGET` 选择一个尚不存在的绝对路径。先验清单，确认应有 25,047 件及可用空间，再恢复。

```bash
D=/var/lib/drama-plus-cos-20261213
pin=ec7f1b0f33d2272e67098b01dbd0ea7661dd1943c3fae4838b5f9275ca373de7
batch=(--manifest "$D/verified.jsonl" --manifest-sha256 "$pin" --scope backup)
python3 -IB "$D/bin/cos_restore_media.py" "${batch[@]}"
python3 -IB "$D/bin/cos_restore_media.py" "${batch[@]}" --source cos --restore "${TARGET:?需独立恢复目录}"
```

目标本身对应 `static/`。使用 `--sample 25` 可做抽样，每次使用新目录。`--scope live` 仅代表切换时的 25,469 件，包含旧备份中没有的 422 件，不覆盖切换后新增内容。禁止直接覆盖线上或凭抽样结果清除回退原件。
