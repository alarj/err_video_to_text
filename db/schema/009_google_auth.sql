-- Google Identity Services kasutajad ja ERR2TEXT-i rakenduserollid.

CREATE SEQUENCE app_users_seq START WITH 1 INCREMENT BY 1 NOCACHE;

CREATE TABLE app_users (
    user_id NUMBER(19) DEFAULT app_users_seq.NEXTVAL NOT NULL,
    public_id VARCHAR2(36 CHAR) NOT NULL,
    identity_provider VARCHAR2(100 CHAR),
    external_subject VARCHAR2(255 CHAR),
    email VARCHAR2(320 CHAR),
    display_name VARCHAR2(250 CHAR),
    role_code VARCHAR2(30 CHAR) DEFAULT 'USER' NOT NULL,
    enabled NUMBER(1) DEFAULT 1 NOT NULL,
    start_date DATE DEFAULT SYSDATE NOT NULL,
    end_date DATE,
    created TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    last_updated TIMESTAMP,
    CONSTRAINT app_users_pk PRIMARY KEY (user_id),
    CONSTRAINT app_users_public_id_uq UNIQUE (public_id),
    CONSTRAINT app_users_identity_uq UNIQUE (identity_provider, external_subject),
    CONSTRAINT app_users_email_uq UNIQUE (email),
    CONSTRAINT app_users_role_ck CHECK (role_code IN ('USER', 'ADMIN')),
    CONSTRAINT app_users_enabled_ck CHECK (enabled IN (0, 1))
);

COMMENT ON TABLE app_users IS 'Google autentimisega ERR2TEXT-i kasutajad ja rakenduserollid';
COMMENT ON COLUMN app_users.identity_provider IS 'Autentimispakkuja püsiv kood, Google kasutajal GOOGLE';
COMMENT ON COLUMN app_users.external_subject IS 'Google stabiilne sub-tunnus';
COMMENT ON COLUMN app_users.role_code IS 'Rakenduseroll USER või ADMIN';
COMMENT ON COLUMN app_users.enabled IS '1 lubab ja 0 keelab kasutajal sisse logida';
