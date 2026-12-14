-- 포털 배포 전에 DBeaver 에서 inventory DB 에 실행
-- 개발자용 챗봇(/dev-chat) 기록: 사용자 메시지·도구 호출·확인·오류 (응답 본문·쿠키는 남기지 않음)
-- 여러 번 실행해도 안전하다(IF NOT EXISTS). 표가 없어도 챗봇은 동작한다(기록만 빠짐).

CREATE SCHEMA IF NOT EXISTS portal;

CREATE TABLE IF NOT EXISTS portal.dev_chat_logs (
  id              bigserial      PRIMARY KEY,
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  user_email      varchar(255)   NOT NULL,
  conversation_id varchar(100)   NOT NULL,
  kind            varchar(20)    NOT NULL,  -- message | tool | confirm | error
  user_text       varchar(1000),
  tool            varchar(50),
  app_key         varchar(30),
  method          varchar(10),
  path            varchar(500),
  status          integer,
  duration_ms     integer,
  neurons         double precision,
  note            varchar(300)
);

CREATE INDEX IF NOT EXISTS idx_dev_chat_logs_created_at
  ON portal.dev_chat_logs (created_at);

CREATE INDEX IF NOT EXISTS idx_dev_chat_logs_user_email
  ON portal.dev_chat_logs (user_email);

-- 소유자 맞춤: portal.push_subscriptions 와 같은 소유자로 (포털 앱 계정이 읽고 쓸 수 있게)
DO $$
DECLARE
  owner_name text;
BEGIN
  SELECT tableowner INTO owner_name
    FROM pg_tables
   WHERE schemaname = 'portal' AND tablename = 'push_subscriptions';

  IF owner_name IS NULL THEN
    RAISE NOTICE 'portal.push_subscriptions 가 없어 소유자를 바꾸지 않았습니다.';
  ELSE
    EXECUTE format('ALTER TABLE portal.dev_chat_logs OWNER TO %I', owner_name);
  END IF;
END
$$;
