import { SurvivalMode, SURVIVAL_STATES } from './survival-mode.js';

export class ResilienceManager {
  constructor({
    survival = new SurvivalMode(),
    checkpoint,
    verifyIntegrity,
    restoreLastKnownGood,
    pauseDeployments,
    freezeSensitiveWrites,
    notify,
  } = {}) {
    this.survival = survival;
    this.checkpoint = checkpoint;
    this.verifyIntegrity = verifyIntegrity;
    this.restoreLastKnownGood = restoreLastKnownGood;
    this.pauseDeployments = pauseDeployments;
    this.freezeSensitiveWrites = freezeSensitiveWrites;
    this.notify = notify;
  }

  async handleIncident(event = {}) {
    const severity = String(event.severity || 'medium').toLowerCase();
    if (severity === 'critical' || event.integrityUncertain === true) {
      this.survival.enterReadOnly(event.reason || 'critical_incident');
      await this.pauseDeployments?.(event);
      await this.freezeSensitiveWrites?.(event);
    } else {
      this.survival.recordFailure(event);
    }

    const checkpoint = await this.checkpoint?.({
      reason: event.reason || 'incident',
      state: this.survival.snapshot(),
      excludeSecrets: true,
    });

    const integrity = await this.verifyIntegrity?.({ event, checkpoint });
    const report = {
      type: 'MEL_RESILIENCE_INCIDENT',
      at: new Date().toISOString(),
      event: sanitizeEvent(event),
      survival: this.survival.snapshot(),
      checkpoint: checkpoint ? sanitizeCheckpoint(checkpoint) : null,
      integrity: integrity ?? 'UNKNOWN',
      autoRestoreEligible: this.survival.state !== SURVIVAL_STATES.HALTED
        && integrity === false && event.allowAuthorizedRollback === true,
    };

    await this.notify?.(report);
    return report;
  }

  #recovering = false;

  async recover({ approved = false, reason = 'recovery' } = {}) {
    const reject = code => ({ ok: false, code, state: this.survival.state });
    const halted = () => this.survival.state === SURVIVAL_STATES.HALTED;
    if (approved !== true) return reject('RECOVERY_APPROVAL_REQUIRED');
    if (halted()) return reject('OWNER_HALT_ACTIVE');
    if (this.#recovering) return reject('RECOVERY_IN_PROGRESS');

    // An adapter may finish after a stop or after a new integrity incident.
    // Only the operation still owning RECOVERY can commit the return to NORMAL.
    const interrupted = () => halted() ? reject('OWNER_HALT_ACTIVE')
      : this.survival.state !== SURVIVAL_STATES.RECOVERY ? reject('RECOVERY_INTERRUPTED') : null;
    const fail = code => {
      const stop = interrupted();
      if (stop) return stop;
      this.survival.enterReadOnly(code.toLowerCase());
      return reject(code);
    };
    this.#recovering = true;
    let verifying = false;
    try {
      this.survival.enterRecovery(reason);
      if (typeof this.restoreLastKnownGood !== 'function' || typeof this.verifyIntegrity !== 'function') {
        return fail('RECOVERY_ADAPTER_REQUIRED');
      }
      const result = await this.restoreLastKnownGood({ reason });
      const stop = interrupted();
      if (stop) return stop;
      if (result?.ok === false || result?.restored === false ||
          (result?.ok !== true && result?.restored !== true)) return fail('RESTORE_UNCONFIRMED');
      verifying = true;
      const integrity = await this.verifyIntegrity({ reason: 'post_restore', result });
      const changed = interrupted();
      if (changed) return changed;
      if (integrity !== true) return fail('POST_RESTORE_INTEGRITY_FAILED');
      this.survival.state = SURVIVAL_STATES.NORMAL;
      return { ok: true, state: this.survival.state, restored: true };
    } catch {
      return fail(verifying ? 'POST_RESTORE_INTEGRITY_FAILED' : 'RESTORE_FAILED');
    } finally {
      this.#recovering = false;
    }
  }

  ownerHalt(reason = 'owner_requested_shutdown') {
    return this.survival.halt(reason);
  }
}

function sanitizeEvent(event) {
  const clone = { ...event };
  delete clone.secret;
  delete clone.token;
  delete clone.password;
  delete clone.authorization;
  return clone;
}

function sanitizeCheckpoint(checkpoint) {
  if (typeof checkpoint !== 'object' || checkpoint === null) return checkpoint;
  const clone = { ...checkpoint };
  delete clone.secret;
  delete clone.token;
  delete clone.password;
  delete clone.authorization;
  return clone;
}
