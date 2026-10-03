import { NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import InstituteData from '@/models/InstituteData';
import { resolveInstitute } from '@/lib/instituteScope';
import seedData, { emptyData } from '@/state/seedData';

export const dynamic = 'force-dynamic';

function sanitizeDocument(doc) {
  if (!doc) return null;
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.__v;
  delete obj.identifier;
  delete obj.createdAt;
  delete obj.updatedAt;
  return obj;
}

export async function GET(req) {
  try {
    await connectToDatabase();
    const { institute } = await resolveInstitute(req);

    let record = institute;
    if (!record) {
      record = await InstituteData.findOne({ identifier: 'primary_institute' });
    }

    if (!record) {
      const initial = emptyData();
      record = await InstituteData.create({
        identifier: 'primary_institute',
        ...initial,
      });
      return NextResponse.json({ ok: true, data: initial, version: 0, source: 'mongodb_initialized' });
    }

    const data = sanitizeDocument(record);
    return NextResponse.json({ ok: true, data, version: record.version || 0, source: 'mongodb' });
  } catch (error) {
    console.error('Error fetching data from MongoDB:', error);
    return NextResponse.json(
      { ok: false, error: error.message || 'Database fetch failed' },
      { status: 500 }
    );
  }
}

export async function PUT(req) {
  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const payload = body.data || body;

    if (!payload || !payload.students || !payload.teachers) {
      return NextResponse.json({ ok: false, error: 'Invalid institute dataset payload' }, { status: 400 });
    }

    const { institute } = await resolveInstitute(req);
    const filter = institute ? { _id: institute._id } : { identifier: 'primary_institute' };

    // Notice: slos and dailyLog are intentionally OMITTED from $set below.
    // They are updated atomically via /api/slos and /api/daily-log,
    // which permanently prevents background syncs or stale tabs from overwriting them!
    const updateOps = {
      $set: {
        admin: payload.admin,
        teachers: payload.teachers || [],
        classes: payload.classes || [],
        subjects: payload.subjects || [],
        students: payload.students || [],
        attendance: payload.attendance || [],
        tests: payload.tests || [],
        feePayments: payload.feePayments || [],
        feeSubmissions: payload.feeSubmissions || [],
        salaryPayments: payload.salaryPayments || [],
      },
      $inc: { version: 1 },
    };

    const updated = await InstituteData.findOneAndUpdate(
      filter,
      updateOps,
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return NextResponse.json({ ok: true, data: sanitizeDocument(updated), version: updated.version, source: 'mongodb_updated' });
  } catch (error) {
    console.error('Error updating data in MongoDB:', error);
    return NextResponse.json(
      { ok: false, error: error.message || 'Database update failed' },
      { status: 500 }
    );
  }
}

export async function POST(req) {
  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'reset_demo';

    let newData;
    if (action === 'clear_all') {
      newData = emptyData();
    } else {
      newData = seedData();
    }

    const { institute } = await resolveInstitute(req);
    const filter = institute ? { _id: institute._id } : { identifier: 'primary_institute' };

    const updated = await InstituteData.findOneAndUpdate(
      filter,
      {
        $set: {
          admin: newData.admin,
          teachers: newData.teachers || [],
          classes: newData.classes || [],
          subjects: newData.subjects || [],
          students: newData.students || [],
          slos: newData.slos || [],
          dailyLog: newData.dailyLog || [],
          attendance: newData.attendance || [],
          tests: newData.tests || [],
          feePayments: newData.feePayments || [],
          feeSubmissions: newData.feeSubmissions || [],
          salaryPayments: newData.salaryPayments || [],
        },
        $inc: { version: 1 },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return NextResponse.json({ ok: true, data: sanitizeDocument(updated), message: 'Database reset successfully.' });
  } catch (error) {
    console.error('Error resetting MongoDB data:', error);
    return NextResponse.json(
      { ok: false, error: error.message || 'Database reset failed' },
      { status: 500 }
    );
  }
}
