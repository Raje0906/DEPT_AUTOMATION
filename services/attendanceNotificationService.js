const nodemailer = require('nodemailer');
const whatsappService = require('./whatsappService');

function getMailTransporter() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: false,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

async function notifyDefaulterStudents(audits = [], { channels = ['whatsapp'] } = {}) {
  const results = [];
  const transporter = channels.includes('email') ? getMailTransporter() : null;

  for (const audit of audits) {
    const entry = {
      student_id: audit.student_id,
      enrollment_no: audit.enrollment_no,
      name: audit.name,
      whatsapp: null,
      email: null,
    };

    if (channels.includes('whatsapp') && audit.enrollment_no) {
      try {
        entry.whatsapp = await whatsappService.sendDefaulterAlert({
          enrollmentNo: audit.enrollment_no,
          overallPercentage: audit.overall_percentage,
          shortfalls: (audit.subject_shortfalls || [])
            .filter(s => Number(s.percentage) < 75)
            .map(s => ({
              code: s.subject_code,
              name: s.subject_name,
              percentage: s.percentage,
              attended: s.attended,
              total: s.total,
            })),
          actionPlan: audit.action_plan,
        });
      } catch (err) {
        entry.whatsapp = { success: false, error: err.message };
      }
    }

    if (channels.includes('email')) {
      if (!transporter) {
        entry.email = { success: false, skipped: true, reason: 'SMTP not configured' };
      } else if (!audit.email) {
        entry.email = { success: false, skipped: true, reason: 'No student email' };
      } else {
        try {
          await transporter.sendMail({
            from: `"Department Attendance Cell" <${process.env.SMTP_USER}>`,
            to: audit.email,
            subject: `[Attendance Alert] ${audit.month} Defaulter Notice (${audit.overall_percentage}%)`,
            text:
              `Dear ${audit.name} (${audit.enrollment_no}),\n\n` +
              `Your attendance for ${audit.month} is ${audit.overall_percentage}% (Tier: ${audit.defaulter_tier}), which is below the 75% threshold.\n\n` +
              `Diagnosis: ${audit.ai_pattern_analysis || 'Attendance shortfall'}\n\n` +
              `Please log in to the Department Automation Portal to review your Remedial Action Plan and sign your undertaking.\n\n` +
              `— Department of Computer Engineering`,
          });
          entry.email = { success: true };
        } catch (err) {
          entry.email = { success: false, error: err.message };
        }
      }
    }

    results.push(entry);
  }

  return results;
}

module.exports = {
  notifyDefaulterStudents,
};
