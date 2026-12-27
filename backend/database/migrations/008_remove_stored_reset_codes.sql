-- 008: Password reset codes used to be queued like any WhatsApp message, where most staff roles could read
-- them, and the desk could keep a copy of what the number sent. They no longer are (sendResetCode); remove
-- the ones already stored. The pattern matches resetCodeText() in services/whatsapp.ts.

-- Queued or failed ones must not go out, or be retried, with their text removed.
UPDATE wa_messages
SET body = '[reset code removed]',
    status = CASE WHEN status IN ('queued', 'failed') THEN 'cancelled' ELSE status END
WHERE body ~ '^\d{6} is your .*password reset code\.';

UPDATE wa_broadcasts
SET body = '[reset code removed]'
WHERE body ~ '^\d{6} is your .*password reset code\.';

UPDATE desk_messages
SET body = '[reset code removed]'
WHERE from_me AND body ~ '^\d{6} is your .*password reset code\.';
