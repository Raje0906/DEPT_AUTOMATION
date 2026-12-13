const express = require('express');
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const {
  parseTimeToMinutes,
  timesOverlap,
  getIsoDayOfWeek,
  findTimetableRoomClashes,
  findBookingConflicts,
} = require('../services/bookingService');

const router = express.Router();
router.use(verifyToken, requireRole('faculty', 'hod'));

// ─── GET /api/bookings/resources ─────────────────────────────────────────────
router.get('/resources', async (req, res) => {
  try {
    const [resourcesRes, clubsRes, divisionsRes] = await Promise.all([
      pool.query(
        `SELECT * FROM department_resources WHERE is_active = TRUE AND category <> 'HARDWARE_KIT' ORDER BY category ASC, code ASC`
      ),
      pool.query(`SELECT id, name, code, category FROM clubs ORDER BY name ASC`),
      pool.query(
        `SELECT DISTINCT division, current_semester AS semester
         FROM students
         WHERE division IS NOT NULL AND TRIM(division) <> ''
         ORDER BY current_semester ASC, division ASC`
      ),
    ]);

    res.json({
      resources: resourcesRes.rows,
      clubs: clubsRes.rows,
      divisions: divisionsRes.rows,
    });
  } catch (err) {
    console.error('[Bookings] GET /resources error:', err.message);
    res.status(500).json({ error: 'Failed to load department resources' });
  }
});

// ─── POST /api/bookings/resources ────────────────────────────────────────────
router.post('/resources', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const { name, code, category, location = '', capacity = 60, specs = '' } = req.body || {};
    if (!name || !code || !category) {
      return res.status(400).json({ error: 'name, code, and category are required.' });
    }
    const validCategories = ['CLASSROOM', 'LAB', 'SEMINAR_HALL'];
    if (!validCategories.includes(category)) {
      return res.status(400).json({ error: 'Invalid resource category. Only rooms, labs, and seminar halls are allowed.' });
    }

    const result = await pool.query(
      `INSERT INTO department_resources (name, code, category, location, capacity, specs)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [name.trim(), code.trim(), category, location.trim(), Math.max(1, Number(capacity) || 1), specs.trim()]
    );
    res.status(201).json({ resource: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A resource with this code already exists.' });
    }
    console.error('[Bookings] POST /resources error:', err.message);
    res.status(500).json({ error: 'Failed to create resource' });
  }
});

// ─── GET /api/bookings/availability ──────────────────────────────────────────
router.get('/availability', async (req, res) => {
  try {
    const { date, start_time, end_time, academic_year = '2026-27' } = req.query;
    if (!date || !start_time || !end_time) {
      return res.status(400).json({ error: 'date, start_time, and end_time are required.' });
    }

    const [resourcesRes, bookingsRes, slotsRes, examPlansRes] = await Promise.all([
      pool.query(`SELECT * FROM department_resources WHERE is_active = TRUE AND category <> 'HARDWARE_KIT' ORDER BY category, code`),
      pool.query(
        `SELECT rb.*, u.name AS booked_by_name
         FROM resource_bookings rb
         JOIN users u ON u.id = rb.booked_by_user_id
         WHERE rb.booking_date = $1 AND rb.status <> 'CANCELLED'`,
        [date]
      ),
      pool.query(
        `SELECT ts.*, f.employee_id AS primary_faculty_abbr
         FROM timetable_slots ts
         LEFT JOIN faculty f ON f.id = ts.faculty_id
         WHERE ts.academic_year = $1 AND ts.is_active = TRUE`,
        [academic_year]
      ),
      pool.query(
        `SELECT ep.id, ep.title, ep.exam_type, ep.start_time, ep.end_time, ep.rooms, u.name AS created_by_name
         FROM exam_plans ep
         LEFT JOIN users u ON u.id = ep.created_by
         WHERE ep.exam_date = $1`,
        [date]
      ),
    ]);

    const availability = resourcesRes.rows.map((resource) => {
      const bookingConflicts = findBookingConflicts({
        resourceId: resource.id,
        bookingDate: date,
        startTime: start_time,
        endTime: end_time,
        existingBookings: bookingsRes.rows,
      });
      const examConflicts = examPlansRes.rows.filter((ep) => {
        if (!timesOverlap(start_time, end_time, ep.start_time, ep.end_time)) return false;
        return (ep.rooms || []).some(
          (rm) => String(rm.room_no || rm.code || '').trim().toUpperCase() === String(resource.code || '').trim().toUpperCase()
        );
      });
      const allBookingConflicts = [
        ...bookingConflicts.map((b) => ({
          id: b.id,
          title: b.title,
          purpose_type: b.purpose_type,
          start_time: b.start_time,
          end_time: b.end_time,
          status: b.status,
          booked_by_name: b.booked_by_name,
        })),
        ...examConflicts.map((ep) => ({
          id: `exam-${ep.id}`,
          title: `${ep.title} (${ep.exam_type})`,
          purpose_type: 'EXAM',
          start_time: ep.start_time,
          end_time: ep.end_time,
          status: 'CONFIRMED',
          booked_by_name: ep.created_by_name || 'Exam Coordinator',
        })),
      ];
      const timetableClashes = findTimetableRoomClashes({
        resource,
        bookingDate: date,
        startTime: start_time,
        endTime: end_time,
        timetableSlots: slotsRes.rows,
      });

      let availabilityStatus = 'AVAILABLE';
      if (allBookingConflicts.length > 0) availabilityStatus = 'BOOKED';
      else if (timetableClashes.length > 0) availabilityStatus = 'TIMETABLE_OCCUPIED';

      return {
        ...resource,
        availability_status: availabilityStatus,
        booking_conflicts: allBookingConflicts,
        timetable_clashes: timetableClashes.map((s) => ({
          division: s.division,
          subject_label: s.subject_label,
          start_time: s.start_time,
          end_time: s.end_time,
          faculty_abbr: s.primary_faculty_abbr || s.faculty_abbr,
          room_no: s.room_no,
        })),
      };
    });

    res.json({ date, start_time, end_time, availability });
  } catch (err) {
    console.error('[Bookings] GET /availability error:', err.message);
    res.status(500).json({ error: 'Failed to check resource availability' });
  }
});

// ─── GET /api/bookings ───────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const { date, from_date, to_date, category, resource_id, status, academic_year = '2026-27' } = req.query;
    const params = [];
    let sql = `
      SELECT rb.*,
             dr.name AS resource_name,
             dr.code AS resource_code,
             dr.category AS resource_category,
             dr.location AS resource_location,
             u.name AS booked_by_name,
             u.role AS booked_by_role,
             c.name AS club_name
      FROM resource_bookings rb
      JOIN department_resources dr ON dr.id = rb.resource_id
      JOIN users u ON u.id = rb.booked_by_user_id
      LEFT JOIN clubs c ON c.id = rb.club_id
      WHERE dr.category <> 'HARDWARE_KIT'
    `;

    if (date) {
      params.push(date);
      sql += ` AND rb.booking_date = $${params.length}`;
    } else {
      if (from_date) {
        params.push(from_date);
        sql += ` AND rb.booking_date >= $${params.length}`;
      }
      if (to_date) {
        params.push(to_date);
        sql += ` AND rb.booking_date <= $${params.length}`;
      }
    }
    if (category && category !== 'ALL') {
      params.push(category);
      sql += ` AND dr.category = $${params.length}`;
    }
    if (resource_id) {
      params.push(Number(resource_id));
      sql += ` AND rb.resource_id = $${params.length}`;
    }
    if (status && status !== 'ALL') {
      params.push(status);
      sql += ` AND rb.status = $${params.length}`;
    }

    sql += ` ORDER BY rb.booking_date ASC, rb.start_time ASC, rb.id DESC`;
    const bookingsRes = await pool.query(sql, params);

    let timetableForDate = [];
    if (date) {
      const dow = getIsoDayOfWeek(date);
      if (dow && dow <= 6) {
        const ttRes = await pool.query(
          `SELECT ts.*, f.employee_id AS primary_faculty_abbr
           FROM timetable_slots ts
           LEFT JOIN faculty f ON f.id = ts.faculty_id
           WHERE ts.academic_year = $1 AND ts.day_of_week = $2 AND ts.is_active = TRUE
             AND ts.room_no IS NOT NULL AND TRIM(ts.room_no) <> ''
           ORDER BY ts.start_time ASC, ts.room_no ASC`,
          [academic_year, dow]
        );
        timetableForDate = ttRes.rows;
      }
    }

    res.json({
      bookings: bookingsRes.rows,
      timetable_slots: timetableForDate,
    });
  } catch (err) {
    console.error('[Bookings] GET / error:', err.message);
    res.status(500).json({ error: 'Failed to load bookings' });
  }
});

// ─── POST /api/bookings ──────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  try {
    const {
      resource_id,
      title,
      purpose_type,
      booking_date,
      start_time,
      end_time,
      division = null,
      club_id = null,
      notes = '',
      override_timetable = false,
      academic_year = '2026-27',
    } = req.body || {};

    if (!resource_id || !title || !purpose_type || !booking_date || !start_time || !end_time) {
      return res.status(400).json({
        error: 'resource_id, title, purpose_type, booking_date, start_time, and end_time are required.',
      });
    }

    const validPurposes = ['EXTRA_LECTURE', 'CLUB_EVENT', 'WORKSHOP', 'PROJECT_LAB', 'EXAM', 'MEETING'];
    if (!validPurposes.includes(purpose_type)) {
      return res.status(400).json({ error: 'Invalid purpose_type.' });
    }

    const startMins = parseTimeToMinutes(start_time);
    const endMins = parseTimeToMinutes(end_time);
    if (startMins === null || endMins === null || startMins >= endMins) {
      return res.status(400).json({ error: 'Valid start_time and end_time required (end_time must be after start_time).' });
    }

    const resLookup = await pool.query(
      `SELECT * FROM department_resources WHERE id = $1 AND is_active = TRUE AND category <> 'HARDWARE_KIT'`,
      [Number(resource_id)]
    );
    if (resLookup.rows.length === 0) {
      return res.status(404).json({ error: 'Room or lab resource not found.' });
    }
    const resource = resLookup.rows[0];

    const allowedByCategory = {
      CLASSROOM: ['EXTRA_LECTURE', 'EXAM', 'WORKSHOP', 'MEETING'],
      LAB: ['PROJECT_LAB', 'EXAM', 'EXTRA_LECTURE', 'WORKSHOP'],
      SEMINAR_HALL: ['CLUB_EVENT', 'WORKSHOP', 'MEETING'],
    };
    const allowedPurposes = allowedByCategory[resource.category];
    if (allowedPurposes && !allowedPurposes.includes(purpose_type)) {
      const messages = {
        CLASSROOM: 'Classrooms only support extra lectures, theory examinations, workshops, and meetings (use Labs for project labs or Seminar Hall for club events).',
        LAB: 'Labs only support project lab sessions, practical exams, extra practicals, and workshops (use Classrooms for theory exams/meetings or Seminar Hall for club events).',
        SEMINAR_HALL: 'Seminar Hall is reserved for club events, workshops, and meetings (use Classrooms for theory exams or Labs for practical exams).',
      };
      return res.status(400).json({
        error: messages[resource.category] || 'Purpose type is not permitted for this resource category.',
      });
    }

    const [existingBookingsRes, slotsRes, examPlansRes] = await Promise.all([
      pool.query(
        `SELECT rb.*, u.name AS booked_by_name
         FROM resource_bookings rb
         JOIN users u ON u.id = rb.booked_by_user_id
         WHERE rb.resource_id = $1 AND rb.booking_date = $2 AND rb.status <> 'CANCELLED'`,
        [resource.id, booking_date]
      ),
      pool.query(
        `SELECT ts.*, f.employee_id AS primary_faculty_abbr
         FROM timetable_slots ts
         LEFT JOIN faculty f ON f.id = ts.faculty_id
         WHERE ts.academic_year = $1 AND ts.is_active = TRUE`,
        [academic_year]
      ),
      pool.query(
        `SELECT ep.id, ep.title, ep.exam_type, ep.start_time, ep.end_time, ep.rooms
         FROM exam_plans ep
         WHERE ep.exam_date = $1`,
        [booking_date]
      ),
    ]);

    const examConflicts = examPlansRes.rows.filter((ep) => {
      if (!timesOverlap(start_time, end_time, ep.start_time, ep.end_time)) return false;
      return (ep.rooms || []).some(
        (rm) => String(rm.room_no || rm.code || '').trim().toUpperCase() === String(resource.code || '').trim().toUpperCase()
      );
    });
    if (examConflicts.length > 0) {
      const e = examConflicts[0];
      return res.status(409).json({
        error: `Exam clash: ${resource.name} is reserved for exam "${e.title}" (${e.start_time}–${e.end_time}).`,
      });
    }

    const bookingConflicts = findBookingConflicts({
      resourceId: resource.id,
      bookingDate: booking_date,
      startTime: start_time,
      endTime: end_time,
      existingBookings: existingBookingsRes.rows,
    });
    if (bookingConflicts.length > 0) {
      const c = bookingConflicts[0];
      return res.status(409).json({
        error: `Booking clash: ${resource.name} is already booked for "${c.title}" (${c.start_time}–${c.end_time}) by ${c.booked_by_name}.`,
        conflicts: bookingConflicts,
      });
    }

    const timetableClashes = findTimetableRoomClashes({
      resource,
      bookingDate: booking_date,
      startTime: start_time,
      endTime: end_time,
      timetableSlots: slotsRes.rows,
    });
    if (timetableClashes.length > 0 && !(override_timetable && req.user.role === 'hod')) {
      const t = timetableClashes[0];
      return res.status(409).json({
        error: `Timetable clash: Room ${t.room_no} has a regular ${t.division} lecture (${t.subject_label}, ${t.start_time}–${t.end_time}).`,
        timetable_clashes: timetableClashes,
      });
    }

    const initialStatus = req.user.role === 'hod' || req.user.role === 'faculty' ? 'CONFIRMED' : 'PENDING';
    const approvedBy = initialStatus === 'CONFIRMED' ? req.user.id : null;

    const insertRes = await pool.query(
      `INSERT INTO resource_bookings
         (resource_id, booked_by_user_id, title, purpose_type, booking_date, start_time, end_time, division, club_id, notes, status, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [
        resource.id,
        req.user.id,
        title.trim(),
        purpose_type,
        booking_date,
        start_time.trim(),
        end_time.trim(),
        division || null,
        club_id ? Number(club_id) : null,
        notes ? notes.trim() : null,
        initialStatus,
        approvedBy,
      ]
    );

    res.status(201).json({ booking: insertRes.rows[0] });
  } catch (err) {
    console.error('[Bookings] POST / error:', err.message);
    res.status(500).json({ error: 'Failed to create booking' });
  }
});

// ─── PATCH /api/bookings/:id/status ──────────────────────────────────────────
router.patch('/:id/status', async (req, res) => {
  try {
    const bookingId = Number(req.params.id);
    const { status } = req.body || {};
    if (!['CONFIRMED', 'CANCELLED'].includes(status)) {
      return res.status(400).json({ error: 'Status must be CONFIRMED or CANCELLED.' });
    }

    const existing = await pool.query(`SELECT * FROM resource_bookings WHERE id = $1`, [bookingId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found.' });
    }
    const booking = existing.rows[0];

    const isCreator = Number(booking.booked_by_user_id) === Number(req.user.id);
    const isStaff = req.user.role === 'hod' || req.user.role === 'faculty';
    if (status === 'CONFIRMED' && !isStaff) {
      return res.status(403).json({ error: 'Only Faculty or HOD can confirm bookings.' });
    }
    if (status === 'CANCELLED' && !isStaff && !isCreator) {
      return res.status(403).json({ error: 'You can only cancel your own booking.' });
    }

    const updated = await pool.query(
      `UPDATE resource_bookings
       SET status = $1, approved_by = CASE WHEN $1 = 'CONFIRMED' THEN $2 ELSE approved_by END
       WHERE id = $3
       RETURNING *`,
      [status, req.user.id, bookingId]
    );
    res.json({ booking: updated.rows[0] });
  } catch (err) {
    console.error('[Bookings] PATCH /:id/status error:', err.message);
    res.status(500).json({ error: 'Failed to update booking status' });
  }
});

// ─── DELETE /api/bookings/:id ────────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const bookingId = Number(req.params.id);
    const existing = await pool.query(`SELECT * FROM resource_bookings WHERE id = $1`, [bookingId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found.' });
    }
    const booking = existing.rows[0];
    if (req.user.role !== 'hod' && Number(booking.booked_by_user_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Only HOD or the booking creator can delete this booking.' });
    }

    await pool.query(`DELETE FROM resource_bookings WHERE id = $1`, [bookingId]);
    res.json({ success: true });
  } catch (err) {
    console.error('[Bookings] DELETE /:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete booking' });
  }
});

module.exports = router;
