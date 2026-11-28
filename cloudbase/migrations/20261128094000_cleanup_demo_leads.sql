-- 20261128094000_cleanup_demo_leads
-- 只保留最新一条端到端验证线索作为演示，清掉更早的合成数据

DELETE FROM leads WHERE external_id IN ('ingest-test-1', '9c3e068fc9acb0b9');
