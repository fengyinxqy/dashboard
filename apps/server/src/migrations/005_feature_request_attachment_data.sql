-- 005_feature_request_attachment_data.sql — 附件二进制落库，兼容无服务器/多实例部署

ALTER TABLE feature_request_attachments ADD COLUMN data BLOB;
