import { Router } from 'express';

const router = Router();

// Keep the endpoint inert until WhatsApp is intentionally restored in a later release.
router.all('*', (_req, res) => {
  res.status(503).json({
    error: {
      code: 'FEATURE_DISABLED',
      message: 'WhatsApp receipt sending is disabled in this release',
    },
  });
});

export default router;
