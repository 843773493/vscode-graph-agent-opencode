CREATE TABLE IF NOT EXISTS execution_queue_revision (
    singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1),
    revision INTEGER NOT NULL CHECK(revision>=0)
);
INSERT OR IGNORE INTO execution_queue_revision(singleton_id, revision) VALUES(1, 0);
CREATE TABLE IF NOT EXISTS execution_queue (
    checkpoint_ns TEXT NOT NULL,
    job_id TEXT NOT NULL,
    execution_id TEXT NOT NULL,
    admission_commit_id INTEGER NOT NULL REFERENCES storage_commits(commit_id),
    input_json TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    queue_dispatch_policy TEXT NOT NULL CHECK(queue_dispatch_policy IN ('after_execution','after_execution_interrupt')),
    phase TEXT NOT NULL CHECK(phase IN ('queued','claimed','started','terminal')),
    claim_owner TEXT,
    claim_generation INTEGER NOT NULL DEFAULT 0 CHECK(claim_generation>=0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    queue_position INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0 CHECK(priority IN (0,1)),
    dispatch_order INTEGER,
    notice_selection_json TEXT,
    idle_eligible INTEGER NOT NULL CHECK(idle_eligible IN (0,1)),
    PRIMARY KEY(checkpoint_ns, job_id),
    UNIQUE(checkpoint_ns, admission_commit_id),
    UNIQUE(checkpoint_ns, execution_id),
    CHECK((phase='queued' AND claim_owner IS NULL AND claim_generation=0)
       OR (phase IN ('claimed','started') AND claim_owner IS NOT NULL AND claim_generation>0)
       OR phase='terminal')
);
CREATE UNIQUE INDEX IF NOT EXISTS execution_queue_single_active
    ON execution_queue(checkpoint_ns) WHERE phase IN ('claimed','started');
CREATE INDEX IF NOT EXISTS execution_queue_runnable
    ON execution_queue(checkpoint_ns, admission_commit_id) WHERE phase<>'terminal';
CREATE TRIGGER IF NOT EXISTS execution_queue_terminal
AFTER UPDATE OF outcome ON executions
WHEN NEW.outcome<>'unknown'
BEGIN
    UPDATE execution_queue SET phase='terminal', updated_at=NEW.updated_at
        WHERE execution_id=NEW.execution_id AND phase<>'terminal';
END;
CREATE TRIGGER IF NOT EXISTS execution_queue_insert_revision AFTER INSERT ON execution_queue
BEGIN
    UPDATE execution_queue_revision SET revision=revision+1 WHERE singleton_id=1;
END;
CREATE TRIGGER IF NOT EXISTS execution_queue_update_revision AFTER UPDATE ON execution_queue
BEGIN
    UPDATE execution_queue_revision SET revision=revision+1 WHERE singleton_id=1;
END;
CREATE TABLE execution_steers (
    checkpoint_ns TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    execution_id TEXT NOT NULL REFERENCES executions(execution_id),
    item_id TEXT NOT NULL UNIQUE REFERENCES item_catalog(item_id),
    message_id TEXT NOT NULL UNIQUE,
    submission_hash TEXT NOT NULL,
    accepted_commit_id INTEGER NOT NULL REFERENCES storage_commits(commit_id),
    status TEXT NOT NULL CHECK(status IN ('pending','applied','not_applied')),
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    reason TEXT,
    assembly_id TEXT REFERENCES context_assemblies(assembly_id),
    model_call_id TEXT,
    PRIMARY KEY(checkpoint_ns,execution_id,operation_id),
    CHECK((status='pending' AND reason IS NULL AND assembly_id IS NULL AND model_call_id IS NULL)
       OR (status='applied' AND reason IS NULL AND assembly_id IS NOT NULL AND model_call_id IS NOT NULL)
       OR (status='not_applied' AND reason IS NOT NULL AND assembly_id IS NULL AND model_call_id IS NULL))
);
CREATE INDEX execution_steers_execution ON execution_steers(execution_id,accepted_commit_id);
CREATE INDEX execution_queue_scheduling ON execution_queue(checkpoint_ns,priority,queue_position) WHERE phase='queued';
CREATE INDEX execution_queue_dispatch_order ON execution_queue(dispatch_order);
CREATE TABLE user_questions (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL UNIQUE,
    markdown TEXT NOT NULL,
    turn_id TEXT,
    model_call_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    deleted_at TEXT
);
CREATE INDEX user_questions_visible ON user_questions(deleted_at,sequence);
CREATE TABLE user_question_state (singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1),revision INTEGER NOT NULL);
INSERT INTO user_question_state VALUES(1,0);
CREATE TRIGGER user_question_insert AFTER INSERT ON user_questions BEGIN
    UPDATE user_question_state SET revision=revision+1 WHERE singleton_id=1;
END;
CREATE TRIGGER user_question_update AFTER UPDATE ON user_questions BEGIN
    UPDATE user_question_state SET revision=revision+1 WHERE singleton_id=1;
END;
