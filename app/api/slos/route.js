import { NextResponse } from 'next/server';
import crypto from 'crypto';
import InstituteData from '@/models/InstituteData';
import { resolveInstitute } from '@/lib/instituteScope';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found' }, { status: status || 404 });
    }

    const { searchParams } = new URL(req.url);
    const classId = searchParams.get('classId');
    const subjectId = searchParams.get('subjectId');

    let slos = institute.slos || [];
    if (classId) {
      slos = slos.filter((s) => s.classId === classId);
    }
    if (subjectId && subjectId !== 'all') {
      slos = slos.filter((s) => s.subjectId === subjectId);
    }

    return NextResponse.json({ ok: true, slos, count: slos.length, version: institute.version });
  } catch (err) {
    console.error('GET /api/slos error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to fetch SLOs' }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found' }, { status: status || 404 });
    }

    const body = await req.json().catch(() => ({}));
    let slosToAdd = [];

    // Mode 1: Array of ready-made items (used by Admin bulk import or multi-item adds)
    if (Array.isArray(body.items) && body.items.length > 0) {
      slosToAdd = body.items
        .filter((item) => item && typeof item.text === 'string' && item.text.trim())
        .map((item) => ({
          id: item.id || `slo_${crypto.randomUUID().slice(0, 8)}`,
          classId: String(item.classId || '').trim(),
          subjectId: String(item.subjectId || '').trim(),
          term: String(item.term || 'Term 1').trim(),
          text: String(item.text).trim().slice(0, 500),
        }));
    }
    // Mode 2: Lines from textarea (used by Feed SLOs screen)
    else if (body.lines !== undefined || body.text !== undefined) {
      const rawLines = Array.isArray(body.lines)
        ? body.lines
        : typeof body.text === 'string'
        ? body.text.split('\n')
        : typeof body.lines === 'string'
        ? body.lines.split('\n')
        : [];

      const cleanTexts = rawLines.map((l) => (typeof l === 'string' ? l.trim() : '')).filter(Boolean);

      if (!body.classId || !body.subjectId) {
        return NextResponse.json(
          { ok: false, error: 'classId and subjectId are required.' },
          { status: 400 }
        );
      }

      slosToAdd = cleanTexts.map((txt) => ({
        id: `slo_${crypto.randomUUID().slice(0, 8)}`,
        classId: String(body.classId).trim(),
        subjectId: String(body.subjectId).trim(),
        term: String(body.term || 'Term 1').trim(),
        text: txt.slice(0, 500),
      }));
    }
    // Mode 3: Single item
    else if (body.text && body.classId && body.subjectId) {
      slosToAdd = [
        {
          id: body.id || `slo_${crypto.randomUUID().slice(0, 8)}`,
          classId: String(body.classId).trim(),
          subjectId: String(body.subjectId).trim(),
          term: String(body.term || 'Term 1').trim(),
          text: String(body.text).trim().slice(0, 500),
        },
      ];
    }

    if (slosToAdd.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'No valid SLO text provided.' },
        { status: 400 }
      );
    }

    // Atomic update: push new SLOs and bump version
    const result = await InstituteData.updateOne(
      { _id: institute._id },
      {
        $push: { slos: { $each: slosToAdd } },
        $inc: { version: 1 },
      }
    );

    if (result.matchedCount === 0) {
      return NextResponse.json({ ok: false, error: 'Failed to update institute SLOs.' }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      slos: slosToAdd,
      count: slosToAdd.length,
      version: (institute.version || 0) + 1,
    });
  } catch (err) {
    console.error('POST /api/slos error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to add SLOs' }, { status: 500 });
  }
}

export async function DELETE(req) {
  try {
    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found.' }, { status: status || 404 });
    }

    const { searchParams } = new URL(req.url);
    const classId = searchParams.get('classId');
    const subjectId = searchParams.get('subjectId');

    if (!classId && !subjectId) {
      return NextResponse.json({ ok: false, error: 'classId or subjectId required.' }, { status: 400 });
    }

    const pullFilter = {};
    if (classId) pullFilter.classId = classId;
    if (subjectId) pullFilter.subjectId = subjectId;

    await InstituteData.updateOne(
      { _id: institute._id },
      {
        $pull: { slos: pullFilter, dailyLog: pullFilter },
        $inc: { version: 1 },
      }
    );

    return NextResponse.json({ ok: true, message: 'Associated SLOs and daily logs removed.' });
  } catch (err) {
    console.error('DELETE /api/slos error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to remove SLOs' }, { status: 500 });
  }
}

