INSERT INTO execution_queue (
    checkpoint_ns,job_id,execution_id,admission_commit_id,input_json,input_hash,
    queue_dispatch_policy,phase,claim_owner,claim_generation,created_at,updated_at,
    queue_position,priority,dispatch_order,notice_selection_json,idle_eligible
)
SELECT checkpoint_ns,job_id,execution_id,admission_commit_id,input_json,input_hash,
    CASE delivery_policy WHEN 'after_turn' THEN 'after_execution' WHEN 'after_interrupt' THEN 'after_execution_interrupt' END,
    phase,claim_owner,claim_generation,created_at,updated_at,
    queue_position,priority,dispatch_order,notice_selection_json,0
FROM execution_queue_v34;
DROP TABLE execution_queue_v34;
DROP TABLE runtime_execution_wakeups;
