import { Router } from 'express';

import { InvalidPhoneNumberError } from '../relay/phone';
import type { QueueRelayService } from '../relay/QueueRelayService';

/**
 * Click-to-call routes.
 *
 *   POST /api/calls/click-to-call   { agentExtension, customerNumber, ... }
 *   GET  /api/calls/:callId         last known (masked) state of a relay call
 */
export function createCallsRouter(relay: QueueRelayService): Router {
  const router = Router();

  router.post('/click-to-call', async (req, res) => {
    const body = req.body ?? {};
    const { agentExtension, customerNumber, outboundCallerIdNumber, crmReference } = body;

    if (typeof agentExtension !== 'string' || typeof customerNumber !== 'string') {
      res.status(400).json({
        error: 'agentExtension and customerNumber are required string fields',
      });
      return;
    }

    try {
      const result = await relay.placeCall({
        agentExtension,
        customerNumber,
        outboundCallerIdNumber:
          typeof outboundCallerIdNumber === 'string' ? outboundCallerIdNumber : undefined,
        crmReference: typeof crmReference === 'string' ? crmReference : undefined,
      });

      // 202: the originate has been queued at the PBX; the call is not yet up.
      const httpStatus = result.status === 'failed' ? 502 : 202;
      res.status(httpStatus).json(result);
    } catch (err) {
      if (err instanceof InvalidPhoneNumberError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get('/:callId', (req, res) => {
    const record = relay.getCall(req.params.callId);
    if (!record) {
      res.status(404).json({ error: 'Unknown callId' });
      return;
    }
    res.json(record);
  });

  return router;
}
