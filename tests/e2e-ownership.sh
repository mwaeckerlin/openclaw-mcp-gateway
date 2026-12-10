#!/usr/bin/env bash
# Ownership contract of tests/e2e.sh with a fake `docker` first in PATH: a run
# changes only the stack it owns, only while the lock of the checkout is held,
# and only when its containers were listed and carry this checkout's owner
# label; its pairing goes into an env file of the run, never into test/.env.
# The fake docker records its calls; no stack is started.
#
# Usage: tests/e2e-ownership.sh

set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT

# The runner runs in a copy of the checkout, with its own lock, build/ and
# test/ directories: the real checkout, its lock and the env files of a run
# that goes on there are never touched. The copy holds the files of «another
# run»: a synthetic test/.env and an env file of another run in build/.
FIXTURE="${WORK}/checkout"
mkdir -p "${FIXTURE}/tests" "${FIXTURE}/test" "${FIXTURE}/build"
cp "${ROOT}/tests/e2e.sh" "${ROOT}/tests/with-image.sh" "${FIXTURE}/tests/"
cp "${ROOT}/test/generate-pairing.mjs" "${ROOT}/test/docker-compose.yml" "${FIXTURE}/test/"
FIXTURE="$(cd "${FIXTURE}" && pwd)"
OWNER="$(printf '%s' "${FIXTURE}" | sha256sum | cut -c1-8)"
SENTINEL="${FIXTURE}/build/e2e-openclaw-mcp-gateway-e2e-0000beef-run1.env"
echo "pairing of another run" > "${SENTINEL}"
SENTINEL_SUM=$(sha256sum < "${SENTINEL}")
echo "synthetic pairing of test/.env" > "${FIXTURE}/test/.env"
TEST_ENV_SUM=$(sha256sum < "${FIXTURE}/test/.env")

# the env files in build/ that a run of this contract created, never the one of another run
_leftovers() {
    local file
    for file in "${FIXTURE}"/build/e2e-*.env; do
        [[ -e "${file}" && "${file}" != "${SENTINEL}" ]] && echo "${file}"
    done
}
_remove_leftovers() { _leftovers | while IFS= read -r file; do rm -f "${file}"; done; }
_others_intact() {
    [[ -f "${SENTINEL}" && "$(sha256sum < "${SENTINEL}")" == "${SENTINEL_SUM}" && "$(sha256sum < "${FIXTURE}/test/.env")" == "${TEST_ENV_SUM}" ]]
}

# the services and networks of the test stack carry the label of the queue and the owner label
echo "==> Ownership contract: tests/e2e.sh and test/docker-compose.yml"
EMPTY_ENV="${WORK}/empty.env"
: > "${EMPTY_ENV}"
if env E2E_OWNER=abc12345 E2E_SERVER_IMAGE=server:probe E2E_CLIENT_IMAGE=client:probe PACTA_LOCK_HOLDER_MACHINE=probe-run OPENCLAW_E2E_GATEWAY_TOKEN=probe-token \
    docker compose --env-file "${EMPTY_ENV}" -f "${ROOT}/test/docker-compose.yml" config --format json > "${WORK}/rendered.json" 2> /dev/null; then
    UNLABELLED=$(node -e '
        const config = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        const services = Object.entries(config.services);
        const networks = Object.entries(config.networks ?? {});
        const missing = [...services, ...networks].filter(([, entry]) => entry.labels?.["claude.machine-run"] !== "probe-run" || entry.labels?.["openclaw-mcp-gateway.e2e-owner"] !== "abc12345").map(([name]) => name);
        process.stdout.write(services.length === 4 && networks.length === 2 ? missing.join(" ") : `expected 4 services and 2 networks, found ${services.length} and ${networks.length}`);
    ' "${WORK}/rendered.json")
    if [[ -z "${UNLABELLED}" ]]; then
        _pass "every_service_and_network_carries_queue_and_owner_label"
    else
        _fail "every_service_and_network_carries_queue_and_owner_label" "without both labels: ${UNLABELLED}"
    fi
else
    _fail "every_service_and_network_carries_queue_and_owner_label" "docker compose config failed on test/docker-compose.yml"
fi

mkdir "${WORK}/bin"
cat > "${WORK}/bin/docker" << 'FAKE'
#!/usr/bin/env bash
echo "$*" >> "${FAKE_DOCKER_LOG}"
case "$1" in
    volume | network)
        if [[ "$2" == ls ]]; then
            mode="${FAKE_VOLUMES:-absent}"
            [[ "$1" == network ]] && mode="${FAKE_NETWORKS:-absent}"
            # the query is `--filter label=...` or `--filter name=...`; FAKE_VIA names the one that answers,
            # the other one is listed successfully and empty
            query="${4%%=*}"
            [[ "${FAKE_VIA:-both}" != both && "${FAKE_VIA}" != "${query}" ]] && exit 0
            project="${COMPOSE_PROJECT_NAME:-}"
            case "${mode}" in
                fail) exit 1 ;;
                substring) echo "other-${project}_x ffffffff" ;;
                own) echo "${project}_x ${FAKE_OWNER}" ;;
                foreign) echo "${project}_x ffffffff" ;;
                unlabelled) echo "${project}_x " ;;
                mixed) echo "${project}_x ${FAKE_OWNER}"; echo "${project}_y " ;;
            esac
        fi
        ;;
    ps)
        # the containers as id|label, printed the way the --format of the caller asks: with the id, or the label alone
        case "${FAKE_PS}" in
            fail) exit 1 ;;
            none) CONTAINERS="" ;;
            own) CONTAINERS="c1|${FAKE_OWNER}" ;;
            own_and_own) CONTAINERS="c1|${FAKE_OWNER}"$'\n'"c2|${FAKE_OWNER}" ;;
            foreign) CONTAINERS="c1|ffffffff" ;;
            unlabelled) CONTAINERS="c1|" ;;
            own_then_unlabelled) CONTAINERS="c1|${FAKE_OWNER}"$'\n'"c2|" ;;
            unlabelled_then_own) CONTAINERS="c1|"$'\n'"c2|${FAKE_OWNER}" ;;
        esac
        FORMAT=""
        for ((i = 1; i < $#; i++)); do [[ "${!i}" == --format ]] && { j=$((i + 1)); FORMAT="${!j}"; }; done
        while IFS= read -r CONTAINER; do
            [[ -z "${CONTAINER}" ]] && continue
            if [[ "${FORMAT}" == '{{.ID}}'* ]]; then echo "${CONTAINER}"; else echo "${CONTAINER#*|}"; fi
        done <<< "${CONTAINERS}"
        ;;
    inspect) echo "192.0.2.77" ;;
    image)
        if [[ "$2" == ls ]]; then
            case "${FAKE_IMAGE_LS:-present}" in
                fail) exit 1 ;;
                absent) exit 0 ;;
                *) echo "0123456789ab"; exit 0 ;;
            esac
        fi
        [[ "$2" == rm && -n "${FAKE_RM_SLEEP:-}" ]] && { sleep "${FAKE_RM_SLEEP}"; echo "removal finished" >> "${FAKE_DOCKER_LOG}"; }
        [[ "$2" == rm && ( -n "${FAKE_IMAGE_RM_FAILS:-}" || "${FAKE_IMAGE_RM:-}" == fail ) ]] && exit 1
        ;;
    build)
        [[ -n "${FAKE_BUILD_SLEEP:-}" ]] && sleep "${FAKE_BUILD_SLEEP}"
        [[ "${FAKE_BUILD:-}" == fail ]] && exit 1
        ;;
    compose)
        case " $* " in
            *" ps -q "*) echo "fake-container" ;;
            *" run "*) exit "${FAKE_RUN_STATUS:-0}" ;;
            *" down "*)
                # the removal of the stack fails from the Nth call on
                echo x >> "${FAKE_DOCKER_LOG}.downs"
                [[ -n "${FAKE_DOWN_FAILS_FROM:-}" && $(wc -l < "${FAKE_DOCKER_LOG}.downs") -ge ${FAKE_DOWN_FAILS_FROM} ]] && exit 1
                ;;
        esac
        ;;
esac
exit 0
FAKE
chmod +x "${WORK}/bin/docker"
export PATH="${WORK}/bin:${PATH}"
export FAKE_DOCKER_LOG="${WORK}/docker.log"
export FAKE_OWNER="${OWNER}"
unset E2E_LOCK_FILE

# runs the tests/e2e.sh of the copy with the fake listing; sets STATUS and OUTPUT, DOWN=1 when
# the fake docker saw the removal of a stack
_run() {
    _remove_leftovers
    : > "${FAKE_DOCKER_LOG}"
    : > "${FAKE_DOCKER_LOG}.downs"
    OUTPUT=$(FAKE_PS="$1" bash "${FIXTURE}/tests/e2e.sh" 2>&1)
    STATUS=$?
    DOWN=0
    grep -q -E '^(compose .* down|image rm)' "${FAKE_DOCKER_LOG}" && DOWN=1
}

_run own
if [[ ${STATUS} -eq 0 && ${DOWN} -eq 1 ]] \
    && grep -q -E '^compose --env-file \.\./build/e2e-openclaw-mcp-gateway-e2e-[0-9a-f]{8}-run[0-9]+\.env up -d --wait openclaw mcp-gateway$' "${FAKE_DOCKER_LOG}" \
    && grep -q -F -e '--no-deps -e OPENCLAW_GATEWAY_ADDRESS=192.0.2.77 test-client' "${FAKE_DOCKER_LOG}"; then
    _pass "own_stack_is_started_used_and_removed"
else
    _fail "own_stack_is_started_used_and_removed" "exit ${STATUS}, removed ${DOWN}: ${OUTPUT}"
fi
if [[ -z "$(_leftovers)" ]] && _others_intact; then
    _pass "env_file_of_the_run_is_removed_and_those_of_other_runs_stay"
else
    _fail "env_file_of_the_run_is_removed_and_those_of_other_runs_stay" "left by the run: $(_leftovers); others intact: $(_others_intact && echo yes || echo no)"
fi

FAKE_RUN_STATUS=3
export FAKE_RUN_STATUS
_run own
if [[ ${STATUS} -eq 3 && ${DOWN} -eq 1 ]]; then
    _pass "failed_test_client_fails_the_run_and_the_stack_is_removed"
else
    _fail "failed_test_client_fails_the_run_and_the_stack_is_removed" "exit ${STATUS}, removed ${DOWN}: ${OUTPUT}"
fi
unset FAKE_RUN_STATUS

_run fail
if [[ ${DOWN} -eq 0 && "${OUTPUT}" == *"could not be listed"* ]]; then
    _pass "failed_listing_keeps_the_stack"
else
    _fail "failed_listing_keeps_the_stack" "removed ${DOWN}: ${OUTPUT}"
fi

_run foreign
if [[ ${DOWN} -eq 0 && "${OUTPUT}" == *"container of another owner"* ]]; then
    _pass "container_of_another_owner_keeps_the_stack"
else
    _fail "container_of_another_owner_keeps_the_stack" "removed ${DOWN}: ${OUTPUT}"
fi

# a container without the owner label is no owned container, alone or beside own ones
for listing in unlabelled own_then_unlabelled unlabelled_then_own; do
    _run "${listing}"
    if [[ ${DOWN} -eq 0 && "${OUTPUT}" == *"container of another owner"* ]]; then
        _pass "${listing}_container_keeps_the_stack"
    else
        _fail "${listing}_container_keeps_the_stack" "removed ${DOWN}: ${OUTPUT}"
    fi
done

# several own containers, and a successful listing without a container, are owned
for listing in own_and_own none; do
    _run "${listing}"
    if [[ ${STATUS} -eq 0 && ${DOWN} -eq 1 ]]; then
        _pass "${listing}_stack_is_removed"
    else
        _fail "${listing}_stack_is_removed" "exit ${STATUS}, removed ${DOWN}: ${OUTPUT}"
    fi
done

# the removal of the stack fails before the start: nothing starts
FAKE_DOWN_FAILS_FROM=1
export FAKE_DOWN_FAILS_FROM
_run own
if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"nothing starts"* ]] && ! grep -q -E '\.env (build|up|run)( |$)' "${FAKE_DOCKER_LOG}"; then
    _pass "failed_removal_before_the_start_prevents_the_start"
else
    _fail "failed_removal_before_the_start_prevents_the_start" "exit ${STATUS}: ${OUTPUT}"
fi
_others_intact || _fail "files_of_other_runs_survive_a_failed_removal_before_the_start" "the env file of another run or test/.env changed"
_remove_leftovers

# the removal fails at the end: the run fails although the test client passed,
# the images stay, and the env file stays for the removal by hand
FAKE_DOWN_FAILS_FROM=2
_run own
LAST_DOWN=$(grep -n -E '^compose .* down ' "${FAKE_DOCKER_LOG}" | tail -n 1 | cut -d: -f1)
if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"was not removed"* ]] \
    && grep -q -F -e '--no-deps -e OPENCLAW_GATEWAY_ADDRESS=192.0.2.77 test-client' "${FAKE_DOCKER_LOG}" \
    && ! tail -n +"${LAST_DOWN}" "${FAKE_DOCKER_LOG}" | grep -q '^image rm' \
    && [[ "$(_leftovers | wc -l)" -eq 1 ]] && _others_intact; then
    _pass "failed_removal_at_the_end_fails_the_run_and_keeps_images_and_its_env_file_only"
else
    _fail "failed_removal_at_the_end_fails_the_run_and_keeps_images_and_its_env_file_only" "exit ${STATUS}: ${OUTPUT}"
fi
_remove_leftovers
unset FAKE_DOWN_FAILS_FROM

# an image that exists and cannot be removed fails the run
FAKE_IMAGE_RM_FAILS=1
export FAKE_IMAGE_RM_FAILS
_run own
if [[ ${STATUS} -ne 0 && "${OUTPUT}" == *"could not be removed"* ]]; then
    _pass "failed_image_removal_fails_the_run"
else
    _fail "failed_image_removal_fails_the_run" "exit ${STATUS}: ${OUTPUT}"
fi
_others_intact || _fail "files_of_other_runs_survive_a_failed_image_removal" "the env file of another run or test/.env changed"
_remove_leftovers
unset FAKE_IMAGE_RM_FAILS

# the lock of the checkout is held: the run changes nothing and calls no docker command
exec 8> "${FIXTURE}/build/e2e.lock"
flock -n 8
_run own
if [[ ${STATUS} -ne 0 && ! -s "${FAKE_DOCKER_LOG}" && "${OUTPUT}" == *"another command of the end-to-end suite"* ]]; then
    _pass "nothing_changes_while_the_lock_is_held"
else
    _fail "nothing_changes_while_the_lock_is_held" "exit ${STATUS}, docker calls $(wc -l < "${FAKE_DOCKER_LOG}"): ${OUTPUT}"
fi
exec 8>&-

if _others_intact && [[ -z "$(_leftovers)" ]]; then
    _pass "test_env_and_the_env_file_of_another_run_are_not_touched"
else
    _fail "test_env_and_the_env_file_of_another_run_are_not_touched" "test/.env or the env file of another run changed or the run left a file"
fi

# the generator never overwrites a file that exists: it may hold the pairing of a run that goes on
PAIRING="${WORK}/pairing.env"
node "${ROOT}/test/generate-pairing.mjs" "${PAIRING}" > /dev/null
FIRST=$(sha256sum < "${PAIRING}")
if ! node "${ROOT}/test/generate-pairing.mjs" "${PAIRING}" > /dev/null 2>&1 && [[ "$(sha256sum < "${PAIRING}")" == "${FIRST}" ]]; then
    _pass "existing_pairing_file_is_not_overwritten"
else
    _fail "existing_pairing_file_is_not_overwritten" "the generator replaced or accepted an existing file"
fi

# the image contract runs against a build of this checkout under its own tag,
# which is removed afterwards; a removal that fails turns a passed check red, a
# failed build runs no check, and a held lock builds nothing
PRODUCT="mwaeckerlin/openclaw-mcp-gateway"
_image() {
    : > "${FAKE_DOCKER_LOG}"
    rm -f "${WORK}/checked"
    printf '#!/usr/bin/env bash\necho "checked $1" > "%s/checked"\nexit %s\n' "${WORK}" "$1" > "${WORK}/check.sh"
    OUTPUT=$(FAKE_BUILD="$2" FAKE_IMAGE_RM="$3" bash "${FIXTURE}/tests/with-image.sh" "${PRODUCT}" "${WORK}/check.sh" 2>&1)
    STATUS=$?
}
_image 0 "" ""
if [[ ${STATUS} -eq 0 ]] && grep -q -E "^build --tag ${PRODUCT}:check-${OWNER} \.( |$)" "${FAKE_DOCKER_LOG}" \
    && [[ "$(cat "${WORK}/checked" 2> /dev/null)" == "checked ${PRODUCT}:check-${OWNER}" ]] \
    && grep -q -E "^image rm ${PRODUCT}:check-${OWNER}( |$)" "${FAKE_DOCKER_LOG}" && [[ $(grep -c "^image rm" "${FAKE_DOCKER_LOG}") -eq 1 ]]; then
    _pass "image_check_runs_against_a_private_build_that_is_removed_afterwards"
else
    _fail "image_check_runs_against_a_private_build_that_is_removed_afterwards" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
_image 0 fail ""
if [[ ${STATUS} -ne 0 && ! -e "${WORK}/checked" ]]; then
    _pass "failed_image_build_runs_no_check"
else
    _fail "failed_image_build_runs_no_check" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
_image 0 "" fail
if [[ ${STATUS} -eq 1 && "${OUTPUT}" == *"could not be removed"* ]]; then
    _pass "failed_image_removal_turns_a_passed_check_red"
else
    _fail "failed_image_removal_turns_a_passed_check_red" "exit ${STATUS}: ${OUTPUT}"
fi
_image 3 "" fail
if [[ ${STATUS} -eq 3 ]]; then
    _pass "failed_check_keeps_its_status_after_a_failed_image_removal"
else
    _fail "failed_check_keeps_its_status_after_a_failed_image_removal" "exit ${STATUS}: ${OUTPUT}"
fi
exec 8> "${FIXTURE}/build/image-check.lock"
flock -n 8
_image 0 "" ""
if [[ ${STATUS} -ne 0 && ! -s "${FAKE_DOCKER_LOG}" && ! -e "${WORK}/checked" && "${OUTPUT}" == *"another image check"* ]]; then
    _pass "image_check_builds_nothing_while_the_lock_is_held"
else
    _fail "image_check_builds_nothing_while_the_lock_is_held" "exit ${STATUS}: ${OUTPUT}; $(cat "${FAKE_DOCKER_LOG}")"
fi
exec 8>&-

# tests/image-contract.sh inspects and removes only containers it created, by id,
# and a container that cannot be started or removed fails the contract
mkdir "${WORK}/image-bin"
cat > "${WORK}/image-bin/docker" << 'FAKE'
#!/usr/bin/env bash
echo "$*" >> "${FAKE_IMAGE_LOG}"
ID=$(printf 'a%.0s' $(seq 1 64))
case "$1" in
    run)
        if [[ " $* " == *" -d "* ]]; then
            [[ "${FAKE_IMAGE_MODE}" == taken ]] && { echo "Conflict. The container name is already in use" >&2; exit 125; }
            echo "${ID}"
        elif [[ "$*" == *"/app/package.json"* ]]; then
            printf '%s' "${FAKE_SHIPPED_VERSION:-}"
        else
            exit "${FAKE_PROBE_STATUS:-127}"
        fi
        ;;
    create)
        [[ "${FAKE_IMAGE_MODE}" == taken ]] && { echo "Conflict. The container name is already in use" >&2; exit 125; }
        echo "${ID}"
        ;;
    wait) echo 1 ;;
    logs) echo "output of the container" ;;
    inspect) echo healthy ;;
    rm)
        [[ "${FAKE_IMAGE_MODE}" == rmfails ]] && { echo "removal in progress" >&2; exit 1; }
        ;;
esac
exit 0
FAKE
chmod +x "${WORK}/image-bin/docker"
export FAKE_IMAGE_LOG="${WORK}/image.log"
for mode in taken rmfails; do
    : > "${FAKE_IMAGE_LOG}"
    IMAGE_OUTPUT=$(PATH="${WORK}/image-bin:${PATH}" FAKE_IMAGE_MODE="${mode}" bash "${ROOT}/tests/image-contract.sh" fake-image 2>&1)
    IMAGE_STATUS=$?
    REMOVALS=$(grep -c '^rm ' "${FAKE_IMAGE_LOG}")
    if [[ "${mode}" == taken ]]; then
        if [[ ${IMAGE_STATUS} -ne 0 && ${REMOVALS} -eq 0 && "${IMAGE_OUTPUT}" == *"could not be started"* && "${IMAGE_OUTPUT}" == *"could not be created"* ]]; then
            _pass "image_contract_removes_no_container_it_did_not_create"
        else
            _fail "image_contract_removes_no_container_it_did_not_create" "exit ${IMAGE_STATUS}, removals ${REMOVALS}: ${IMAGE_OUTPUT}"
        fi
    elif [[ ${IMAGE_STATUS} -ne 0 && ${REMOVALS} -gt 0 && "${IMAGE_OUTPUT}" == *"container_removed"* && "${IMAGE_OUTPUT}" == *"could not be removed"* ]]; then
        _pass "image_contract_fails_on_a_container_that_cannot_be_removed"
    else
        _fail "image_contract_fails_on_a_container_that_cannot_be_removed" "exit ${IMAGE_STATUS}, removals ${REMOVALS}: ${IMAGE_OUTPUT}"
    fi
done

# the version of package.json is found however the contract is called: relatively
# from the root of the project, as the pipeline does, and by absolute path
REAL_VERSION=$(node -p "require('${ROOT}/package.json').version")
for call in relative absolute; do
    if [[ "${call}" == relative ]]; then
        IMAGE_OUTPUT=$(cd "${ROOT}" && PATH="${WORK}/image-bin:${PATH}" FAKE_IMAGE_MODE=ok FAKE_SHIPPED_VERSION="${REAL_VERSION}" bash tests/image-contract.sh fake-image 2>&1)
    else
        IMAGE_OUTPUT=$(PATH="${WORK}/image-bin:${PATH}" FAKE_IMAGE_MODE=ok FAKE_SHIPPED_VERSION="${REAL_VERSION}" bash "${ROOT}/tests/image-contract.sh" fake-image 2>&1)
    fi
    if [[ -n "${REAL_VERSION}" && "${IMAGE_OUTPUT}" == *"PASS  fake-image_package_json_shipped"* ]]; then
        _pass "image_contract_finds_the_package_version_when_called_${call}ly"
    else
        _fail "image_contract_finds_the_package_version_when_called_${call}ly" "${IMAGE_OUTPUT: -500}"
    fi
done

# the absence of an interpreter is shown by docker's 127 only: 0 means it ran, 126 that it
# cannot be invoked (an existing file can give that), and 125, a failure of docker itself, shows nothing
for probe in 127 126 125 0; do
    : > "${FAKE_IMAGE_LOG}"
    IMAGE_OUTPUT=$(PATH="${WORK}/image-bin:${PATH}" FAKE_IMAGE_MODE=ok FAKE_PROBE_STATUS="${probe}" bash "${ROOT}/tests/image-contract.sh" fake-image 2>&1)
    case "${probe}" in
    127) [[ "${IMAGE_OUTPUT}" == *"PASS  fake-image_no_sh"* && "${IMAGE_OUTPUT}" != *"FAIL  fake-image_no_sh"* ]] && ok=yes || ok=no ;;
    126 | 125) [[ "${IMAGE_OUTPUT}" == *"FAIL  fake-image_no_sh: docker run ended with status ${probe}"* && "${IMAGE_OUTPUT}" != *"PASS  fake-image_no_sh"* ]] && ok=yes || ok=no ;;
    0) [[ "${IMAGE_OUTPUT}" == *"FAIL  fake-image_no_sh: /bin/sh exists"* && "${IMAGE_OUTPUT}" != *"PASS  fake-image_no_sh"* ]] && ok=yes || ok=no ;;
    esac
    if [[ "${ok}" == yes ]]; then
        _pass "image_contract_reads_docker_status_${probe}_of_the_interpreter_probe_correctly"
    else
        _fail "image_contract_reads_docker_status_${probe}_of_the_interpreter_probe_correctly" "${IMAGE_OUTPUT: -600}"
    fi
done

# the volumes and networks of the project are owner-checked as the containers are: with no container
# listed, a missing, foreign or mixed owner or a failed listing, found by the label query or by the
# name query alone, keeps everything; a name that only contains the project name is no resource of it
for kind in volume network; do
    for via in name label; do
        for state in unlabelled foreign mixed fail; do
            volumes=absent
            networks=absent
            if [[ "${kind}" == volume ]]; then volumes="${state}"; else networks="${state}"; fi
            export FAKE_VOLUMES="${volumes}" FAKE_NETWORKS="${networks}" FAKE_VIA="${via}"
            _run empty; CHANGED=${DOWN}
            unset FAKE_VOLUMES FAKE_NETWORKS FAKE_VIA
            if [[ ${STATUS} -ne 0 && ${CHANGED} -eq 0 && ( "${OUTPUT}" == *"another owner"* || "${OUTPUT}" == *"could not be listed"* ) ]]; then
                _pass "via_${via}_${state}_${kind}s_keep_the_stack"
            else
                _fail "via_${via}_${state}_${kind}s_keep_the_stack" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT: -300}"
            fi
        done
    done
    volumes=absent
    networks=absent
    if [[ "${kind}" == volume ]]; then volumes=substring; else networks=substring; fi
    export FAKE_VOLUMES="${volumes}" FAKE_NETWORKS="${networks}" FAKE_VIA=name
    _run empty; CHANGED=${DOWN}
    unset FAKE_VOLUMES FAKE_NETWORKS FAKE_VIA
    if [[ ${CHANGED} -eq 1 ]]; then _pass "unrelated_substring_${kind}_name_does_not_block_the_removal"; else _fail "unrelated_substring_${kind}_name_does_not_block_the_removal" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT: -300}"; fi
done
export FAKE_VOLUMES=own FAKE_NETWORKS=own
_run empty; CHANGED=${DOWN}
unset FAKE_VOLUMES FAKE_NETWORKS
if [[ ${CHANGED} -eq 1 ]]; then _pass "owned_volumes_and_networks_do_not_block_the_removal"; else _fail "owned_volumes_and_networks_do_not_block_the_removal" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT: -300}"; fi

# negative in a copy: without the volume and network check, the same foreign volume is removed with the stack
LOOP='for kind in volume network; do'
NOLOOP='for kind in; do'
mkdir -p "$(dirname "${FIXTURE}/tests/e2e-mutant.sh")"
MUTANT=$(<"${FIXTURE}/tests/e2e.sh")
MUTANT="${MUTANT/"${LOOP}"/"${NOLOOP}"}"
printf '%s\n' "${MUTANT}" > "${FIXTURE}/tests/e2e-mutant.sh"
if [[ "${MUTANT}" != *"${LOOP}"* ]]; then
    : > "${FAKE_DOCKER_LOG}"
    _remove_leftovers
    OUTPUT=$(FAKE_PS=empty FAKE_VOLUMES=foreign FAKE_VIA=label bash "${FIXTURE}/tests/e2e-mutant.sh" 2>&1)
    STATUS=$?
    CHANGED=0
    grep -q -E '^(compose .* down|image rm)' "${FAKE_DOCKER_LOG}" && CHANGED=1
    _remove_leftovers
    rm -f "${FIXTURE}/tests/e2e-mutant.sh"
    if [[ ${CHANGED} -eq 1 ]]; then _pass "mutant_without_the_volume_and_network_check_removes_the_foreign_volume"; else _fail "mutant_without_the_volume_and_network_check_removes_the_foreign_volume" "exit ${STATUS}, changed ${CHANGED}: ${OUTPUT: -300}"; fi
else
    _fail "mutant_of_the_volume_check_was_built" "the loop of the owner check has another form"
fi

# the wrapper removes its private tag on every way out: a signal while the build or the check still runs in
# the foreground ends it with 143 and leaves no tag, also when the lookup or the removal fails; a copy
# without the exit trap leaves the tag behind
printf '#!/usr/bin/env bash\nsleep 5\n' > "${WORK}/slow-check.sh"
for phase in build check; do
    for failure in none rm ls; do
        : > "${FAKE_DOCKER_LOG}"
        sleeper=FAKE_UNUSED=1
        [[ "${phase}" == build ]] && sleeper=FAKE_BUILD_SLEEP=5
        injected=FAKE_UNUSED=1
        [[ "${failure}" == rm ]] && injected=FAKE_IMAGE_RM=fail
        [[ "${failure}" == ls ]] && injected=FAKE_IMAGE_LS=fail
        env "${sleeper}" "${injected}" timeout --preserve-status --signal=TERM 2 bash "${FIXTURE}/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/interrupted.out" 2>&1
        STATUS=$?
        # a failed lookup removes nothing; otherwise the removal is tried, also when it fails
        if [[ "${failure}" == ls ]]; then
            ! grep -q -E "^image rm " "${FAKE_DOCKER_LOG}"
        else
            grep -q -E "^image rm ${PRODUCT}:check-${OWNER}( |$)" "${FAKE_DOCKER_LOG}"
        fi
        REMOVAL=$?
        if [[ ${STATUS} -eq 143 && ${REMOVAL} -eq 0 ]] && grep -q -E "^image ls --quiet --filter reference=${PRODUCT}:check-${OWNER}" "${FAKE_DOCKER_LOG}"; then
            _pass "signal_during_the_${phase}_removes_the_tag_and_keeps_143_with_failing_${failure}"
        else
            _fail "signal_during_the_${phase}_removes_the_tag_and_keeps_143_with_failing_${failure}" "exit ${STATUS}: $(cat "${FAKE_DOCKER_LOG}")"
        fi
    done
done
# INT as the first signal ends the wrapper with 130 and removes the tag as well
: > "${FAKE_DOCKER_LOG}"
env FAKE_BUILD_SLEEP=5 timeout --preserve-status --signal=INT 2 bash "${FIXTURE}/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/interrupted.out" 2>&1
STATUS=$?
if [[ ${STATUS} -eq 130 ]] && grep -q -E "^image rm ${PRODUCT}:check-${OWNER}( |$)" "${FAKE_DOCKER_LOG}"; then
    _pass "int_during_the_build_removes_the_tag_and_keeps_130"
else
    _fail "int_during_the_build_removes_the_tag_and_keeps_130" "exit ${STATUS}: $(cat "${FAKE_DOCKER_LOG}")"
fi
mkdir -p "${WORK}/leakyimage/tests"
LEAKY=$(<"${FIXTURE}/tests/with-image.sh")
TRAP='trap finish EXIT'
NOTRAP='trap : EXIT'
LEAKY="${LEAKY/"${TRAP}"/"${NOTRAP}"}"
if [[ "${LEAKY}" == *"${NOTRAP}"* ]]; then
    printf '%s\n' "${LEAKY}" > "${WORK}/leakyimage/tests/with-image.sh"
    : > "${FAKE_DOCKER_LOG}"
    env FAKE_BUILD_SLEEP=5 timeout --preserve-status --signal=TERM 2 bash "${WORK}/leakyimage/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/leaky.out" 2>&1
    if ! grep -q -E "^image rm " "${FAKE_DOCKER_LOG}"; then _pass "mutant_wrapper_without_the_exit_trap_leaves_the_tag_behind"; else _fail "mutant_wrapper_without_the_exit_trap_leaves_the_tag_behind" "$(cat "${FAKE_DOCKER_LOG}")"; fi
else
    _fail "mutant_of_the_wrapper_trap_was_built" "the trap of tests/with-image.sh has another form"
fi

# a second TERM while the removal of the tag runs does not end the wrapper: the removal is finished, the lock stays
# held until then and is free after, and the status is that of the first signal; a copy that resets INT and TERM
# before the cleanup is ended by the second signal
_twice() {
    : > "${FAKE_DOCKER_LOG}"
    env FAKE_BUILD_SLEEP=2 FAKE_RM_SLEEP=10 timeout --preserve-status --signal=TERM 5 timeout --foreground --preserve-status --signal=TERM 1 bash "${FIXTURE}/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/twice.out" 2>&1 &
    local outer=$!
    for _ in $(seq 1 100); do grep -q "^image rm " "${FAKE_DOCKER_LOG}" && break; sleep 0.1; done
    sleep 1.5
    if flock -n "${FIXTURE}/build/image-check.lock" true; then DURING=free; else DURING=held; fi
    wait "${outer}"
    STATUS=$?
    echo "wrapper ended" >> "${FAKE_DOCKER_LOG}"
    if flock -n "${FIXTURE}/build/image-check.lock" true; then AFTER=free; else AFTER=held; fi
    if grep -q "^removal finished" "${FAKE_DOCKER_LOG}"; then FINISHED=yes; else FINISHED=no; fi
    FIN_LINE=$(grep -n "^removal finished" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    END_LINE=$(grep -n "^wrapper ended" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
}
_twice
if [[ "${DURING}" == held && "${AFTER}" == free && "${FINISHED}" == yes && ${STATUS} -eq 143 && -n "${FIN_LINE}" && -n "${END_LINE}" && ${FIN_LINE} -lt ${END_LINE} ]]; then _pass "second_term_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held"; else _fail "second_term_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held" "during ${DURING}, after ${AFTER}, removal finished ${FINISHED}, exit ${STATUS}: $(cat "${FAKE_DOCKER_LOG}")"; fi
mkdir -p "${WORK}/twicewrapper"
mkdir -p "${WORK}/twicewrapper/tests"
OLDTRAP="trap '' INT TERM"
NEWTRAP="trap - INT TERM"
TWICE=$(<"${FIXTURE}/tests/with-image.sh")
TWICE="${TWICE/"${OLDTRAP}"/"${NEWTRAP}"}"
if [[ "${TWICE}" == *"${NEWTRAP}"* && "${TWICE}" != *"${OLDTRAP}"* ]]; then
    printf '%s\n' "${TWICE}" > "${WORK}/twicewrapper/tests/with-image.sh"
    _twice_mutant() { :; }
    : > "${FAKE_DOCKER_LOG}"
    env FAKE_BUILD_SLEEP=2 FAKE_RM_SLEEP=10 timeout --preserve-status --signal=TERM 5 timeout --foreground --preserve-status --signal=TERM 1 bash "${WORK}/twicewrapper/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/twice-mutant.out" 2>&1
    echo "wrapper ended" >> "${FAKE_DOCKER_LOG}"
    # the orphaned removal ends later; the wrapper itself must have ended before it
    sleep 3.5
    FIN_LINE=$(grep -n "^removal finished" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    END_LINE=$(grep -n "^wrapper ended" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    if [[ -n "${END_LINE}" && ( -z "${FIN_LINE}" || ${END_LINE} -lt ${FIN_LINE} ) ]]; then _pass "mutant_that_resets_int_and_term_before_the_cleanup_is_ended_by_the_second_signal"; else _fail "mutant_that_resets_int_and_term_before_the_cleanup_is_ended_by_the_second_signal" "$(cat "${FAKE_DOCKER_LOG}")"; fi
else
    _fail "mutant_of_the_signal_reset_was_built" "the reset of the wrapper has another form"
fi

# a second INT while the removal of the tag runs does not end the wrapper: the removal is finished, the lock stays
# held until then and is free after, and the status is that of the first signal; a copy that resets only INT
# before the cleanup is ended by the second signal
_twiceint() {
    : > "${FAKE_DOCKER_LOG}"
    env FAKE_BUILD_SLEEP=2 FAKE_RM_SLEEP=10 timeout --preserve-status --signal=INT 5 timeout --foreground --preserve-status --signal=TERM 1 bash "${FIXTURE}/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/twiceint.out" 2>&1 &
    local outer=$!
    for _ in $(seq 1 100); do grep -q "^image rm " "${FAKE_DOCKER_LOG}" && break; sleep 0.1; done
    sleep 1.5
    if flock -n "${FIXTURE}/build/image-check.lock" true; then DURING=free; else DURING=held; fi
    wait "${outer}"
    STATUS=$?
    echo "wrapper ended" >> "${FAKE_DOCKER_LOG}"
    if flock -n "${FIXTURE}/build/image-check.lock" true; then AFTER=free; else AFTER=held; fi
    if grep -q "^removal finished" "${FAKE_DOCKER_LOG}"; then FINISHED=yes; else FINISHED=no; fi
    FIN_LINE=$(grep -n "^removal finished" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    END_LINE=$(grep -n "^wrapper ended" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
}
_twiceint
if [[ "${DURING}" == held && "${AFTER}" == free && "${FINISHED}" == yes && ${STATUS} -eq 143 && -n "${FIN_LINE}" && -n "${END_LINE}" && ${FIN_LINE} -lt ${END_LINE} ]]; then _pass "second_int_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held"; else _fail "second_int_during_the_removal_does_not_end_the_wrapper_and_the_lock_stays_held" "during ${DURING}, after ${AFTER}, removal finished ${FINISHED}, exit ${STATUS}: $(cat "${FAKE_DOCKER_LOG}")"; fi
mkdir -p "${WORK}/twiceintwrapper"
mkdir -p "${WORK}/twiceintwrapper/tests"
OLDTRAP="trap '' INT TERM"
NEWTRAP="trap - INT"$'\n'"    trap '' TERM"
TWICE=$(<"${FIXTURE}/tests/with-image.sh")
TWICE="${TWICE/"${OLDTRAP}"/"${NEWTRAP}"}"
if [[ "${TWICE}" == *"${NEWTRAP}"* && "${TWICE}" != *"${OLDTRAP}"* ]]; then
    printf '%s\n' "${TWICE}" > "${WORK}/twiceintwrapper/tests/with-image.sh"
    _twiceint_mutant() { :; }
    : > "${FAKE_DOCKER_LOG}"
    env FAKE_BUILD_SLEEP=2 FAKE_RM_SLEEP=10 timeout --preserve-status --signal=INT 5 timeout --foreground --preserve-status --signal=TERM 1 bash "${WORK}/twiceintwrapper/tests/with-image.sh" "${PRODUCT}" "${WORK}/slow-check.sh" > "${WORK}/twiceint-mutant.out" 2>&1
    echo "wrapper ended" >> "${FAKE_DOCKER_LOG}"
    # the orphaned removal ends later; the wrapper itself must have ended before it
    sleep 3.5
    FIN_LINE=$(grep -n "^removal finished" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    END_LINE=$(grep -n "^wrapper ended" "${FAKE_DOCKER_LOG}" | head -n 1 | cut -d: -f1)
    if [[ -n "${END_LINE}" && ( -z "${FIN_LINE}" || ${END_LINE} -lt ${FIN_LINE} ) ]]; then _pass "mutant_that_resets_only_int_before_the_cleanup_is_ended_by_the_second_int"; else _fail "mutant_that_resets_only_int_before_the_cleanup_is_ended_by_the_second_int" "$(cat "${FAKE_DOCKER_LOG}")"; fi
else
    _fail "mutant_of_the_int_reset_was_built" "the reset of the wrapper has another form"
fi

echo ""
echo "==> Ownership contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
