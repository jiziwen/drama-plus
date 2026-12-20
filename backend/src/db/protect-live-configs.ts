import type Database from 'better-sqlite3'

// 测试进程识别失效、老版本进程或外部脚本直接写库时，仍拒绝已知测试样本。
// 不根据显示名称删除配置，也不影响用户自建的同名服务。
export function protectLiveConfigs(sqlite: Database.Database) {
  for (const event of ['INSERT', 'UPDATE']) {
    sqlite.exec(`CREATE TRIGGER IF NOT EXISTS reject_fixture_config_${event}
      BEFORE ${event} ON ai_service_configs
      WHEN NEW.service_type = 'text' AND NEW.api_key = 'fixture'
        AND NEW.model = '["model-a"]' AND NEW.name IN
          ('AICost fixture', 'Other fixture', '302.AI fixture', '302.AI alias fixture', '302.AI compatible fixture')
      BEGIN
        SELECT RAISE(ABORT, '测试配置禁止写入应用数据库，请使用隔离测试库');
      END`)
  }
}
