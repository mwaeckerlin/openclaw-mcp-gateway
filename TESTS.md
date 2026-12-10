# Tests

Register of all tests, sorted by the [FEATURES.md](FEATURES.md) number each test covers. `npm test` runs everything, locally and in the pipeline. The guard `tests/docs-contract.sh` fails when a feature has no test entry here or a test carries a skip marker.

## Unit

`npm run test:unit` runs `src/*.test.ts` with the Node.js test runner.

- **F1** `src/commands.test.ts` › the gateway token is looked up as Docker secret under `/run/secrets`, then under `/run/secret`; the first file found is read, the second when the first is missing, and without any token the error names the variables and both files.
- **F2** `src/readonly-rpc-tools.test.ts` › openclaw_health, openclaw_status, openclaw_logs, openclaw_gateway_probe, openclaw_gateway_usage_cost, openclaw_doctor: accepted and refused arguments.
- **F2** `src/server.test.ts` › openclaw_health, openclaw_logs, openclaw_gateway_usage_cost dispatch; openclaw_status via the status RPC family; openclaw_logs follow mode refused; openclaw_gateway_status text body and empty body.
- **F2** `src/commands.test.ts` › shapeHttpToolResponse curates openclaw_gateway_status fields using allowlist.
- **F2** `src/server.test.ts` › default/plain logs apply local or UTC formatting; JSON retains logged timestamps; bounded reads reject polling intervals.
- **F3** `src/readonly-rpc-tools.test.ts` › openclaw_channels_status, openclaw_channels_logs: accepted and refused arguments.
- **F3** `src/server.test.ts` › openclaw_channels_status, openclaw_channels_list, openclaw_channels_logs dispatch.
- **F4** `src/readonly-rpc-tools.test.ts` › openclaw_models_status, openclaw_models_list: accepted and refused arguments.
- **F4** `src/server.test.ts` › openclaw_models_status, check=true, openclaw_models_list, openclaw_models_aliases_list, openclaw_models_fallbacks_list dispatch.
- **F4** `src/server.test.ts`, `src/readonly-rpc-tools.test.ts` › native `models.probe` argument mapping, provider/profile requirements, omitted and empty profile selections, `agentId`, unsupported concurrency/token limits, multi-target deadline and timer overflow. Dispatch assertions inspect the actual RPC frames; delayed results use controlled timers.
- **F5** `src/readonly-rpc-tools.test.ts` › openclaw_config_get requires and accepts a path.
- **F5** `src/server.test.ts` › openclaw_config_get extracts a value, exists=false for a missing path, sensitive path blocked; openclaw_config_file, openclaw_config_validate, openclaw_config_schema dispatch.
- **F6** `src/readonly-rpc-tools.test.ts` › openclaw_approvals_get targets, openclaw_nodes_list, openclaw_nodes_status arguments.
- **F6** `src/server.test.ts` › openclaw_approvals_get target local, gateway and node; openclaw_devices_list redacts tokens; openclaw_nodes_pending; openclaw_system_presence.
- **F7** `src/commands.test.ts` › openclaw_sessions_list payload mapping and bounded paging, openclaw_session_status requires exactly one target, buildHttpInvokePayload.
- **F7** `src/server.test.ts` › openclaw_sessions_list formatted JSON and pagination input, curated openclaw_session_status fields.
- **F8** `src/skills.test.ts` › bounded paging, exactly one selector, curated list without path metadata, selected visible skill.
- **F8** `src/server.test.ts` › openclaw_skills_list via skills.status, selected skill detail, openclaw_skills_check counts eligible skills.
- **F9** `src/cron.test.ts` › cron.status, cron.list, cron.add, cron.update, cron.remove, cron.run, cron.runs: every accepted and refused argument.
- **F9** `src/server.test.ts` › cron.status, cron.list and cron.update dispatch; cron validation failure as InvalidParams.
- **F10** `src/readonly-rpc-tools.test.ts` › redactSensitive removes token-like keys, credential and access_key, bearer tokens inside strings, nested objects, and truncates long arrays; it removes a Telegram, Slack, GitHub, Discord, Google, Notion and Anthropic token, a JWT, a password in a URL and key-value pairs from free text, removes a registered secret by its exact value, and keeps ordinary log text.
- **F10** `src/redaction.test.ts`, `src/server.test.ts` › short and JSON-escaped credentials are masked through actual HTTP, Cron, probe and readonly dispatch. Returned JSON remains parseable with unchanged field names, public identifiers, token counters and complete Cron arrays. Credential-named string, numeric and object values are masked whole.
- **F10, F13** `src/gateway-url-credentials.test.ts` › a real local WebSocket server observes Basic authentication; the actual wire value is masked in a dispatched error. HTTP tool calls strip URL user information and retain the Gateway bearer token. Unrelated diagnostics remain readable.
- **F11** `src/server.test.ts` › capability error on gateway 404, 501 and endpoint_disabled; error on 500; timeout; network failure; unknown tool; error details from a JSON body; cron RPC auth failure, not supported and generic failure.
- **F11** `src/cron.test.ts` › gateway-rpc challenge/connect/request flow with protocols 3 to 4, timeout, auth failure, non-ok response, malformed frame, transport error, connection closed before connect.
- **F12** `src/disabled-tools.test.ts` › comma and whitespace separation, empty entries ignored, disabled tools hidden, exact names only.
- **F12** `src/server.test.ts` › disabled tools refused with a clear error.
- **F13** `src/commands.test.ts` › loadGatewayConfig reads URL and token, defaults the URL to http://openclaw:18789.
- **F13** `src/cron.test.ts` › gateway-rpc url converts http to ws and https to wss.
- **F13** `src/server-process.test.ts` › credential-bearing URLs remain supported without disclosure in startup or health output; malformed addresses fail without echoing their submitted contents.
- **F17** `src/listen-address.test.ts` › effective listen address and health URL use the same defaults, trimming, blank-value, IPv6 and port-validation rules; the Dockerfile uses the shared probe.
- `src/package-version.test.ts`, `src/server-process.test.ts` › package version is read from package.json and reported by the actual MCP server; unreadable version metadata fails explicitly.

## End-to-end

`npm run test:e2e` generates a device pairing, starts a local OpenClaw Gateway (`mwaeckerlin/openclaw:gateway`) with the OpenAI-compatible model `test/openai-stub.cjs` in the place of LiteLLM, and this server, and runs `test/e2e.mjs` in a separate container. No test reaches an external system.

- **F1** `test/e2e.mjs` › the client reaches the MCP server over its own network and holds no gateway token; the MCP server takes the gateway token only from the Docker secret `openclaw_gateway_token` at `/run/secrets/openclaw_gateway_token`, a random one per run, and every following tool reaches the gateway with it.
- **F1** `test/e2e.mjs` › actual network segregation uses a successful TCP connection to MCP as a positive control and rejects direct connections to the Gateway hostname and container address.
- **F2** `test/e2e.mjs` › openclaw_gateway_status, openclaw_status, openclaw_health, openclaw_logs, openclaw_gateway_probe, openclaw_gateway_usage_cost, openclaw_doctor against the running gateway.
- **F3** `test/e2e.mjs` › openclaw_channels_list, openclaw_channels_status, openclaw_channels_logs.
- **F4** `test/e2e.mjs` › openclaw_models_status, openclaw_models_list, openclaw_models_aliases_list, openclaw_models_fallbacks_list.
- **F4** `test/e2e.mjs` › `probe: true` with `no-such-provider` reaches the native `models.probe` method and checks its empty-target response, without calling a model provider; a concurrency override is refused.
- **F5** `test/e2e.mjs` › openclaw_config_get including a refused sensitive path, openclaw_config_file, openclaw_config_validate, openclaw_config_schema.
- **F6** `test/e2e.mjs` › openclaw_approvals_get, openclaw_devices_list, openclaw_nodes_list, openclaw_nodes_pending, openclaw_nodes_status, openclaw_system_presence.
- **F7** `test/e2e.mjs` › openclaw_sessions_list.
- **F8** `test/e2e.mjs` › openclaw_skills_list, openclaw_skills_detail of the first listed skill, openclaw_skills_check.
- **F9** `test/e2e.mjs` › a job is added, updated and run; the client waits for that runId's finished/ok record before removing the job. Refused argument variants remain covered.

## Runner ownership

`npm run test:ownership` exercises the real runner and image helpers with a fake Docker command in an isolated copied checkout. It creates no runtime stack and preserves checksummed sentinel env files representing another run.

- `tests/e2e-ownership.sh` › startup, use and removal of its own stack, absent/foreign/mixed owner labels, failed listings and held locks; failed startup cleanup prevents a start, failed final cleanup fails a successful run, and an earlier client failure retains its status.
- `tests/e2e-ownership.sh` › env_file_of_the_run_is_removed_and_those_of_other_runs_stay, test_env_and_the_env_file_of_another_run_are_not_touched and existing_pairing_file_is_not_overwritten — generated pairing files and cleanup remain confined to the owned invocation.
- `tests/e2e-ownership.sh` › image_contract_removes_no_container_it_did_not_create and image_contract_fails_on_a_container_that_cannot_be_removed — actual image-contract functions preserve an existing conflicting container and report failed owned removal.
- `tests/e2e-ownership.sh` › image_contract_reads_docker_status_…_of_the_interpreter_probe_correctly — the actual interpreter probes accept only status 127 as absence; statuses 0, 125 and 126 fail the check.
- `tests/e2e-ownership.sh` › image_contract_finds_the_package_version_when_called_relatively and image_contract_finds_the_package_version_when_called_absolutely — the actual image contract reads the local version from its script's project directory through either invocation path.
- `tests/e2e-ownership.sh` › image_check_runs_against_a_private_build_that_is_removed_afterwards, failed_image_build_runs_no_check, failed_image_removal_turns_a_passed_check_red, failed_check_keeps_its_status_after_a_failed_image_removal and image_check_builds_nothing_while_the_lock_is_held — the wrapper holds its private image lock through build, check and removal.
- `tests/e2e-ownership.sh` › every_service_and_network_carries_queue_and_owner_label — `docker compose config` of `test/docker-compose.yml` renders the label `claude.machine-run` and the owner label on its three services and its two networks.
- `tests/e2e-ownership.sh` › via_name_…_volumes_keep_the_stack, via_label_…_volumes_keep_the_stack, via_name_…_networks_keep_the_stack and via_label_…_networks_keep_the_stack for unlabelled, foreign, mixed and fail, unrelated_substring_volume_name_does_not_block_the_removal, unrelated_substring_network_name_does_not_block_the_removal, owned_volumes_and_networks_do_not_block_the_removal and mutant_without_the_volume_and_network_check_removes_the_foreign_volume — the volumes and networks of the run's stack, found by its compose label or by the name prefix `<project>_`, keep the stack when one has no owner label or another owner, or when their listing fails; a name that only contains the project name and owned volumes and networks do not; a copy of `tests/e2e.sh` without this check removes the foreign volume.
- `tests/e2e-ownership.sh` › signal_during_the_build_removes_the_tag_and_keeps_143_with_failing_none, …_rm and …_ls, the same three for the check, int_during_the_build_removes_the_tag_and_keeps_130, mutant_wrapper_without_the_exit_trap_leaves_the_tag_behind, second_term_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held, second_int_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held and the two mutants that reset the signals before the cleanup — `tests/with-image.sh` ended by TERM during the build or the check exits with 143, and by INT with 130; it looks the tag up and removes it, and a failed lookup or removal keeps that status; a second INT or TERM during the removal neither ends the wrapper nor frees the lock before the removal finished; copies without the exit trap or with the signals reset leave the tag behind or end early.

## Compose contract

- **F18** `tests/compose-contract.sh` › docker-compose_ports_bind_address, readme_example_ports_bind_address, selftest_fixed_address_detected: every port published in `docker-compose.yml` and in the YAML examples of the README starts with `${BIND_ADDRESS:+${BIND_ADDRESS:-}:}`, and an entry without it or with a fixed default address is detected.
- **F18** `tests/compose-contract.sh` › docker-compose_rendered_every_address, docker-compose_renders_without_warning, docker-compose_rendered_bind_address: `docker compose config` renders without a warning, and it renders every port of `docker-compose.yml` without a host address when `BIND_ADDRESS` is unset or empty, which Docker publishes on every IPv4 and IPv6 address, and with exactly the address that `BIND_ADDRESS` names when it is set.

## Image contract

`npm run test:image` builds the checkout's Dockerfile through `tests/with-image.sh` under a private checkout tag, runs the contract on that reference and removes it while holding the image-check lock. The ordinary production build remains available separately.

- **F14** `tests/image-contract.sh` › no sh, no bash, no busybox, no perl: the image is headless.
- **F16** `tests/image-contract.sh` › skill_shipped: `/app/skills/openclaw-mcp-gateway/SKILL.md` in the image equals `SKILL.md`.
- **F17** `tests/image-contract.sh` › healthy_while_gateway_unreachable, logs_unreachable_gateway: the image started without a network and with a gateway address nobody serves turns healthy from its own `HEALTHCHECK`, the health output says «not reachable», and the log names the address and «not reachable» (regression: the shell form needed `/bin/sh`, which the image does not carry, and the Swarm task stayed in «Starting»).
- **F17** `src/server.test.ts` › healthReport is ready when the gateway answers, waits and names the reason when it does not, and counts any HTTP answer as reachable.
- **F17** `test/docker-compose.yml`: the test client waits for the HEALTHCHECK of the image; the compose file sets none of its own.
- **F17** `tests/image-contract.sh` › healthy_on_another_port, healthy_on_an_ipv6_host, healthy_with_a_padded_port_and_host and healthy_with_a_blank_port_and_host — the actual image's health probe follows the supported server settings.
- **F13** `tests/image-contract.sh` › gateway_url_with_credentials and gateway_url_malformed_with_credentials — supported user information stays hidden in health/log output; invalid addresses are refused without disclosure.
- `tests/image-contract.sh` › package_json_shipped — the image includes its package version metadata.

## Workflow contract

- **F15** `tests/workflow-contract.sh` of `mwaeckerlin/scratch`: the reusable workflow selects exactly the images a repository publishes; this repository calls it from `.github/workflows/docker.yml`.
