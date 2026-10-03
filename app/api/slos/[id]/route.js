import { NextResponse } from 'next/server';
import InstituteData from '@/models/InstituteData';
import { resolveInstitute } from '@/lib/instituteScope';

export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json({ ok: false, error: 'SLO ID is required.' }, { status: 400 });
    }

    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found.' }, { status: status || 404 });
    }

    const body = await req.json().catch(() => ({}));
    const cleanText = (body.text || '').trim();

    if (!cleanText) {
      return NextResponse.json({ ok: false, error: 'Text cannot be empty.' }, { status: 400 });
    }

    const result = await InstituteData.updateOne(
      { _id: institute._id, 'slos.id': id },
      {
        $set: { 'slos.$.text': cleanText.slice(0, 500) },
        $inc: { version: 1 },
      }
    );

    if (result.matchedCount === 0) {
      return NextResponse.json({ ok: false, error: 'SLO not found.' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, id, text: cleanText });
  } catch (err) {
    console.error('PATCH /api/slos/[id] error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to update SLO.' }, { status: 500 });
  }
}

export async function DELETE(req, { params }) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json({ ok: false, error: 'SLO ID is required.' }, { status: 400 });
    }

    const { institute, error, status } = await resolveInstitute(req);
    if (!institute) {
      return NextResponse.json({ ok: false, error: error || 'Institute not found.' }, { status: status || 404 });
    }

    const result = await InstituteData.updateOne(
      { _id: institute._id },
      {
        $pull: { slos: { id } },
        $inc: { version: 1 },
      }
    );

    if (result.modifiedCount === 0) {
      return NextResponse.json({ ok: false, error: 'SLO not found or already deleted.' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, id, message: 'SLO deleted successfully.' });
  } catch (err) {
    console.error('DELETE /api/slos/[id] error:', err);
    return NextResponse.json({ ok: false, error: err.message || 'Failed to delete SLO.' }, { status: 500 });
  }
}
