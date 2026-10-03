import { NextResponse } from 'next/server';
import crypto from 'crypto';
import InstituteData from '@/models/InstituteData';
import { resolveInstitute } from '@/lib/instituteScope';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found.' }, { status: status || 404 });
    }

    const { searchParams } = new URL(req.url);
    const classId = searchParams.get('classId');
    const date = searchParams.get('date');

    let logs = institute.dailyLog || [];
    if (classId) {
      logs = logs.filter((l) => l.classId === classId);
    }
    if (date) {
      logs = logs.filter((l) => l.date === date);
    }

    return NextResponse.json({ ok: true, dailyLog: logs, count: logs.length });
  } catch (err) {
    console.error('GET /api/daily-log error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to fetch daily logs.' }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const { institute, session, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found.' }, { status: status || 404 });
    }

    const body = await req.json().catch(() => ({}));
    const { classId, subjectId, date, type, sloIds } = body;

    if (!classId || !subjectId) {
      return NextResponse.json(
        { ok: false, error: 'classId and subjectId are required.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(sloIds) || sloIds.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'At least one SLO must be selected.' },
        { status: 400 }
      );
    }

    const teacherName = session?.name || body.teacher || 'Teacher';
    const logEntry = {
      id: body.id || `log_${crypto.randomUUID().slice(0, 8)}`,
      date: date || new Date().toISOString().slice(0, 10),
      ts: Date.now(),
      classId: String(classId).trim(),
      subjectId: String(subjectId).trim(),
      type: type === 'Revised' ? 'Revised' : 'Taught',
      sloIds: sloIds.map(String),
      teacher: teacherName,
    };

    const result = await InstituteData.updateOne(
      { _id: institute._id },
      {
        $push: { dailyLog: logEntry },
        $inc: { version: 1 },
      }
    );

    if (result.matchedCount === 0) {
      return NextResponse.json({ ok: false, error: 'Failed to record daily log.' }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      log: logEntry,
      version: (institute.version || 0) + 1,
    });
  } catch (err) {
    console.error('POST /api/daily-log error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to save daily log.' }, { status: 500 });
  }
}
