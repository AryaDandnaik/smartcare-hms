import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  UserPlus,
  Users,
  CalendarPlus,
  CheckCircle2,
  Search,
  Printer,
  ArrowRight,
  Loader2,
  RotateCcw,
  Clock,
} from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { Card, CardHeader } from '../../components/common/Card';
import { Button } from '../../components/common/Button';
import { StatusBadge } from '../../components/common/StatusBadge';
import { LoadingIndicator } from '../../components/common/LoadingIndicator';
import { Input } from '../../components/forms/Input';
import { Select } from '../../components/forms/Select';
import { DataTable } from '../../components/tables/DataTable';
import { appointmentService, doctorService, patientService } from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useDebounce } from '../../hooks/useDebounce';
import {
  APPOINTMENT_STATUS,
  BLOOD_GROUPS,
  GENDERS,
  STORAGE_KEYS,
  TIME_SLOTS,
} from '../../utils/constants';
import {
  calculateAgeNumber,
  capitalize,
  formatCurrency,
  formatDate,
  formatTime,
  getTodayISO,
  isFutureDateISO,
} from '../../utils/formatters';

function toApiTime(slot) {
  if (!slot) return '';
  return slot.length === 5 ? `${slot}:00` : slot;
}

const EMPTY_NEW_PATIENT = {
  full_name: '',
  age: '',
  date_of_birth: '',
  gender: 'male',
  mobile_number: '',
  address: '',
  emergency_contact: '',
  blood_group: '',
};

function hasMeaningfulDraft(draft) {
  if (!draft) return false;
  const p = draft.newPatient || {};
  const a = draft.appointment || {};
  return Boolean(
    (p.full_name || '').trim() ||
      (p.mobile_number || '').trim() ||
      (p.date_of_birth || '').trim() ||
      String(p.age ?? '').trim() ||
      (p.address || '').trim() ||
      (p.emergency_contact || '').trim() ||
      (p.blood_group || '').trim() ||
      (a.reason || '').trim()
  );
}

function getDraftKey(userId) {
  return userId ? `${STORAGE_KEYS.REG_DRAFT_PREFIX}${userId}` : null;
}

function loadDraft(userId) {
  const key = getDraftKey(userId);
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function removeDraft(userId) {
  const key = getDraftKey(userId);
  if (!key) return;
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function AppointmentsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { showToast } = useToast();

  const today = getTodayISO();
  const draftHydratedRef = useRef(false);

  const [patientMode, setPatientMode] = useState(() =>
    searchParams.get('patient') ? 'existing' : 'new'
  );
  const [draftRestored, setDraftRestored] = useState(false);

  const [activeDoctors, setActiveDoctors] = useState([]);
  const [todaysBookings, setTodaysBookings] = useState([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState(null);

  const [newPatient, setNewPatient] = useState(EMPTY_NEW_PATIENT);

  // Existing patient search
  const [patientSearch, setPatientSearch] = useState('');
  const debouncedPatientSearch = useDebounce(patientSearch, 250);
  const [matchingPatients, setMatchingPatients] = useState([]);
  const [searchingPatients, setSearchingPatients] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState(null);

  const [appointment, setAppointment] = useState({
    doctor_id: '',
    appointment_date: today,
    time_slot: TIME_SLOTS[2],
    reason: '',
    consultation_fee: '',
  });

  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [lastBooking, setLastBooking] = useState(null);

  // Restore temporary sessionStorage draft isolated to the authenticated user
  useEffect(() => {
    if (!user?.id || draftHydratedRef.current) return;
    draftHydratedRef.current = true;
    if (searchParams.get('patient')) return;

    const saved = loadDraft(user.id);
    if (saved && hasMeaningfulDraft(saved)) {
      if (saved.newPatient) {
        setNewPatient({ ...EMPTY_NEW_PATIENT, ...saved.newPatient });
      }
      if (saved.appointment) {
        setAppointment((prev) => ({ ...prev, ...saved.appointment }));
      }
      if (saved.patientMode === 'new') {
        setPatientMode('new');
      }
      setDraftRestored(true);
    }
  }, [user?.id, searchParams]);

  // Persist incomplete New Patient registration draft in sessionStorage (never localStorage)
  useEffect(() => {
    if (!user?.id || !draftHydratedRef.current) return;
    const key = getDraftKey(user.id);
    if (!key) return;
    const payload = { patientMode, newPatient, appointment };
    if (patientMode === 'new' && hasMeaningfulDraft(payload)) {
      try {
        sessionStorage.setItem(key, JSON.stringify(payload));
      } catch {
        // Ignore quota/storage errors
      }
    }
  }, [user?.id, patientMode, newPatient, appointment]);

  const loadReferenceData = useCallback(async () => {
    try {
      const [docsRes, todayRes] = await Promise.all([
        doctorService.list({ is_active: true, page: 1, page_size: 100 }),
        appointmentService.getToday(),
      ]);
      const docs = docsRes.items || [];
      setActiveDoctors(docs);
      setTodaysBookings(todayRes.items || []);
      setAppointment((prev) => {
        if (prev.doctor_id || docs.length === 0) return prev;
        return {
          ...prev,
          doctor_id: String(docs[0].id),
          consultation_fee: String(docs[0].consultation_fee ?? ''),
        };
      });
    } catch (err) {
      setSubmitError(err.message || 'Unable to load doctors or today’s bookings.');
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData]);

  // Pre-select patient when navigated via ?patient=<id>
  useEffect(() => {
    const preId = searchParams.get('patient');
    if (!preId) return;
    patientService
      .getById(preId)
      .then((p) => {
        setSelectedPatient(p);
        setPatientMode('existing');
      })
      .catch(() => {
        // Ignore invalid pre-select ID
      });
  }, [searchParams]);

  // Search existing patients via backend API
  useEffect(() => {
    if (patientMode !== 'existing') return undefined;
    let cancelled = false;
    setSearchingPatients(true);
    patientService
      .list({
        search: debouncedPatientSearch.trim() || undefined,
        is_active: true,
        page: 1,
        page_size: 6,
      })
      .then((res) => {
        if (!cancelled) setMatchingPatients(res.items || []);
      })
      .catch(() => {
        if (!cancelled) setMatchingPatients([]);
      })
      .finally(() => {
        if (!cancelled) setSearchingPatients(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patientMode, debouncedPatientSearch]);

  const selectedDoctor =
    activeDoctors.find((d) => String(d.id) === String(appointment.doctor_id)) || null;

  const handleDoctorChange = (doctorId) => {
    const doc = activeDoctors.find((d) => String(d.id) === String(doctorId));
    setAppointment((prev) => ({
      ...prev,
      doctor_id: doctorId,
      consultation_fee: doc ? String(doc.consultation_fee ?? '') : prev.consultation_fee,
    }));
    if (errors.doctor_id) setErrors((prev) => ({ ...prev, doctor_id: '' }));
  };

  // Feature 5: DOB ↔ Age Synchronization
  const handleDobChange = (dobValue) => {
    if (!dobValue) {
      setNewPatient((p) => ({ ...p, date_of_birth: '', age: '' }));
      setErrors((prev) => ({ ...prev, date_of_birth: '', age: '' }));
      return;
    }
    if (isFutureDateISO(dobValue)) {
      setNewPatient((p) => ({ ...p, date_of_birth: dobValue, age: '' }));
      setErrors((prev) => ({
        ...prev,
        date_of_birth: 'Date of birth cannot be in the future.',
        age: '',
      }));
      return;
    }
    const derived = calculateAgeNumber(dobValue);
    if (derived === null || derived > 150) {
      setNewPatient((p) => ({ ...p, date_of_birth: dobValue, age: '' }));
      setErrors((prev) => ({
        ...prev,
        date_of_birth: 'Enter a valid date of birth (age 0–150 years).',
        age: '',
      }));
      return;
    }
    setNewPatient((p) => ({ ...p, date_of_birth: dobValue, age: String(derived) }));
    setErrors((prev) => ({ ...prev, date_of_birth: '', age: '' }));
  };

  const handleAgeChange = (ageValue) => {
    // Only editable when DOB is blank (verified DOB is always source of truth).
    setNewPatient((p) => ({ ...p, age: ageValue }));
    if (ageValue !== '') {
      const num = Number(ageValue);
      if (Number.isNaN(num) || num < 0 || num > 150 || !Number.isInteger(num)) {
        setErrors((prev) => ({ ...prev, age: 'Enter a whole number between 0 and 150.' }));
      } else {
        setErrors((prev) => ({ ...prev, age: '' }));
      }
    } else if (errors.age) {
      setErrors((prev) => ({ ...prev, age: '' }));
    }
  };

  const clearDraftAndReset = (showNotice = false) => {
    removeDraft(user?.id);
    setDraftRestored(false);
    setNewPatient(EMPTY_NEW_PATIENT);
    setSelectedPatient(null);
    setPatientSearch('');
    setAppointment((prev) => ({
      ...prev,
      reason: '',
      appointment_date: today,
    }));
    setErrors({});
    setSubmitError('');
    if (showNotice) {
      showToast('Registration draft cleared.', 'info');
    }
  };

  const notifyBookingSuccess = (patientObj, apptObj, isNewPatient) => {
    const timeLabel = formatTime(apptObj.appointment_time);
    if (apptObj.time_auto_adjusted && apptObj.requested_time) {
      showToast(
        `${isNewPatient ? `Registered ${patientObj.full_name} & booked` : 'Booked'} ${apptObj.appointment_code}. Requested ${formatTime(apptObj.requested_time)} was busy — assigned ${timeLabel}.`,
        'warning'
      );
    } else {
      showToast(
        isNewPatient
          ? `Registered ${patientObj.full_name} (${patientObj.patient_code}) & booked ${apptObj.appointment_code} at ${timeLabel}.`
          : `Appointment ${apptObj.appointment_code} booked for ${patientObj.full_name} at ${timeLabel}.`,
        'success'
      );
    }
  };

  const handleSubmitNew = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const nextErrors = {};
    if (!newPatient.full_name.trim()) nextErrors.full_name = 'Full name is required.';

    if (newPatient.date_of_birth) {
      if (isFutureDateISO(newPatient.date_of_birth)) {
        nextErrors.date_of_birth = 'Date of birth cannot be in the future.';
      } else {
        const calc = calculateAgeNumber(newPatient.date_of_birth);
        if (calc === null || calc > 150) {
          nextErrors.date_of_birth = 'Enter a valid date of birth (age 0–150 years).';
        }
      }
    } else if (newPatient.age === '') {
      nextErrors.age = 'Enter Date of Birth or Age.';
    } else {
      const num = Number(newPatient.age);
      if (Number.isNaN(num) || !Number.isInteger(num) || num < 0 || num > 150) {
        nextErrors.age = 'Enter a whole number between 0 and 150.';
      }
    }

    if (!newPatient.mobile_number.trim()) nextErrors.mobile_number = 'Mobile number is required.';
    if (!appointment.doctor_id) nextErrors.doctor_id = 'Select an active doctor.';
    if (!appointment.appointment_date) nextErrors.appointment_date = 'Select date.';
    if (!appointment.time_slot) nextErrors.time_slot = 'Select time.';
    if (!appointment.reason.trim()) nextErrors.reason = 'Reason for visit is required.';

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      showToast('Please fix the highlighted fields.', 'error');
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    let createdPatient = null;
    try {
      // Never invent a fake DOB when only Age is supplied.
      // (`blood_group` is preserved in draft UI only; backend `patients` schema does not store it yet.)
      const patientPayload = {
        full_name: newPatient.full_name.trim(),
        gender: newPatient.gender,
        mobile_number: newPatient.mobile_number.trim(),
        address: newPatient.address.trim() || null,
        emergency_contact: newPatient.emergency_contact.trim() || null,
        ...(newPatient.date_of_birth
          ? { date_of_birth: newPatient.date_of_birth }
          : { age: Number(newPatient.age) }),
      };
      const patientRes = await patientService.create(patientPayload);
      createdPatient = patientRes.patient;
      if (patientRes.warning) {
        showToast(patientRes.warning, 'warning');
      }

      const aptPayload = {
        patient_id: createdPatient.id,
        doctor_id: Number(appointment.doctor_id),
        appointment_date: appointment.appointment_date,
        appointment_time: toApiTime(appointment.time_slot),
        reason: appointment.reason.trim(),
        ...(appointment.consultation_fee !== ''
          ? { consultation_fee: Number(appointment.consultation_fee).toFixed(2) }
          : {}),
      };
      const createdAppt = await appointmentService.create(aptPayload);

      setLastBooking({ patient: createdPatient, appointment: createdAppt });
      notifyBookingSuccess(createdPatient, createdAppt, true);
      clearDraftAndReset(false);
      await loadReferenceData();
    } catch (err) {
      if (createdPatient) {
        removeDraft(user?.id);
        setDraftRestored(false);
        setSelectedPatient(createdPatient);
        setPatientMode('existing');
        setSubmitError(
          `Patient ${createdPatient.full_name} (${createdPatient.patient_code}) was registered, but booking failed: ${err.message} Pick another time and click Book Appointment.`
        );
      } else {
        setSubmitError(err.message || 'Unable to register patient and book appointment.');
      }
      showToast(err.message || 'Booking failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitExisting = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const nextErrors = {};
    if (!selectedPatient) nextErrors.patient_id = 'Select an existing patient first.';
    if (!appointment.doctor_id) nextErrors.doctor_id = 'Select an active doctor.';
    if (!appointment.appointment_date) nextErrors.appointment_date = 'Select date.';
    if (!appointment.time_slot) nextErrors.time_slot = 'Select time.';
    if (!appointment.reason.trim()) nextErrors.reason = 'Reason for visit is required.';

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      showToast('Please select a patient and fill required fields.', 'error');
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    try {
      const createdAppt = await appointmentService.create({
        patient_id: selectedPatient.id,
        doctor_id: Number(appointment.doctor_id),
        appointment_date: appointment.appointment_date,
        appointment_time: toApiTime(appointment.time_slot),
        reason: appointment.reason.trim(),
        ...(appointment.consultation_fee !== ''
          ? { consultation_fee: Number(appointment.consultation_fee).toFixed(2) }
          : {}),
      });
      setLastBooking({ patient: selectedPatient, appointment: createdAppt });
      notifyBookingSuccess(selectedPatient, createdAppt, false);
      clearDraftAndReset(false);
      await loadReferenceData();
    } catch (err) {
      setSubmitError(err.message || 'Unable to book appointment.');
      showToast(err.message || 'Booking failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleComplete = async (apt) => {
    setUpdatingId(apt.id);
    try {
      await appointmentService.updateStatus(apt.id, APPOINTMENT_STATUS.COMPLETED);
      showToast(`${apt.appointment_code} marked Completed.`, 'success');
      await loadReferenceData();
    } catch (err) {
      showToast(err.message || 'Unable to update status.', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  const recentColumns = [
    {
      key: 'appointment_code',
      label: 'Appointment #',
      render: (a) => (
        <span className="inline-flex min-w-[52px] justify-center rounded-md bg-navy-900 px-2 py-1 text-xs font-medium text-white tabular-nums whitespace-nowrap">
          {a.appointment_code}
        </span>
      ),
    },
    {
      key: 'patient_name',
      label: 'Patient',
      render: (a) => (
        <div>
          <p className="text-sm font-medium text-ink">{a.patient_name}</p>
          <p className="text-[11px] text-ink-muted tabular-nums">ID #{a.patient_id}</p>
        </div>
      ),
    },
    {
      key: 'doctor_name',
      label: 'Doctor',
      render: (a) => <span className="text-[13px] text-ink">{a.doctor_name}</span>,
    },
    {
      key: 'appointment_time',
      label: 'Time',
      render: (a) => (
        <span className="text-xs text-ink-muted tabular-nums">
          {formatTime(a.appointment_time)}
        </span>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      render: (a) => <StatusBadge status={a.status} />,
    },
    {
      key: 'action',
      label: 'Action',
      align: 'right',
      render: (a) =>
        a.status === APPOINTMENT_STATUS.ONGOING ? (
          <Button
            size="xs"
            variant="softTeal"
            loading={updatingId === a.id}
            disabled={updatingId === a.id}
            onClick={() => handleComplete(a)}
          >
            Mark Completed
          </Button>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => navigate(`/reception/patients/${a.patient_id}`)}
          >
            View
          </Button>
        ),
    },
  ];

  const hasDraftData = patientMode === 'new' && hasMeaningfulDraft({ newPatient, appointment });

  return (
    <div>
      <PageHeader
        title="Appointments & Patient Registration"
        subtitle="Register a new patient and book an appointment in one step, or book for an existing patient."
        breadcrumbs={[
          { label: 'Reception', to: '/reception/dashboard' },
          { label: 'Appointments & Registration' },
        ]}
      />

      {/* Mode Switcher */}
      <div className="mb-5 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
        <button
          type="button"
          onClick={() => {
            setPatientMode('new');
            setErrors({});
            setSubmitError('');
          }}
          className={`flex items-center gap-3 rounded-[10px] border px-4 py-3 text-left transition-colors ${
            patientMode === 'new'
              ? 'border-teal-600 bg-teal-50/70'
              : 'border-line bg-surface hover:bg-[#F9FAFB]'
          }`}
        >
          <div
            className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${
              patientMode === 'new' ? 'bg-teal-600 text-white' : 'bg-[#F4F7FA] text-ink-muted'
            }`}
          >
            <UserPlus className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-medium text-ink">New Patient</p>
            <p className="text-xs text-ink-muted">Register &amp; book together</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setPatientMode('existing');
            setErrors({});
            setSubmitError('');
          }}
          className={`flex items-center gap-3 rounded-[10px] border px-4 py-3 text-left transition-colors ${
            patientMode === 'existing'
              ? 'border-teal-600 bg-teal-50/70'
              : 'border-line bg-surface hover:bg-[#F9FAFB]'
          }`}
        >
          <div
            className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${
              patientMode === 'existing'
                ? 'bg-teal-600 text-white'
                : 'bg-[#F4F7FA] text-ink-muted'
            }`}
          >
            <Users className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-medium text-ink">Existing Patient</p>
            <p className="text-xs text-ink-muted">Search &amp; book visit</p>
          </div>
        </button>
      </div>

      {/* Draft Restored Notice */}
      {draftRestored && patientMode === 'new' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-teal-100 bg-teal-50 px-4 py-2.5 text-xs text-ink">
          <span>
            Incomplete registration draft restored from this browser session (cleared on submit or logout).
          </span>
          <Button
            size="xs"
            variant="outline"
            icon={RotateCcw}
            onClick={() => clearDraftAndReset(true)}
          >
            Clear Draft
          </Button>
        </div>
      )}

      {/* Confirmation Banner */}
      {lastBooking && (
        <Card className="mb-5 border-success-border bg-success-soft">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="h-5 w-5 text-success shrink-0 mt-0.5" />
              <div className="text-sm space-y-1">
                <p className="font-medium text-ink">
                  Appointment Confirmed —{' '}
                  <span className="tabular-nums">{lastBooking.appointment.appointment_code}</span>
                </p>
                <p className="text-xs text-ink-muted">
                  <strong className="text-ink">{lastBooking.patient.full_name}</strong> (
                  {lastBooking.patient.patient_code}) ·{' '}
                  {lastBooking.appointment.doctor?.full_name} ·{' '}
                  {formatDate(lastBooking.appointment.appointment_date)} at{' '}
                  <strong className="text-ink tabular-nums">
                    {formatTime(lastBooking.appointment.appointment_time)}
                  </strong>{' '}
                  · Fee: {formatCurrency(lastBooking.appointment.consultation_fee, 'INR')} · Status:{' '}
                  <strong className="text-teal-600">{lastBooking.appointment.status}</strong>
                </p>
                {lastBooking.appointment.time_auto_adjusted &&
                  lastBooking.appointment.requested_time && (
                    <p className="inline-flex items-center gap-1.5 rounded-md border border-warning-border bg-warning-soft px-2.5 py-1 text-[11px] text-warning font-medium">
                      <Clock className="h-3.5 w-3.5 shrink-0" />
                      Requested {formatTime(lastBooking.appointment.requested_time)} was already
                      booked — automatically assigned{' '}
                      {formatTime(lastBooking.appointment.appointment_time)}.
                    </p>
                  )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button size="xs" variant="outline" icon={Printer} onClick={() => window.print()}>
                Print Slip
              </Button>
              <Button
                size="xs"
                variant="primary"
                iconRight={ArrowRight}
                onClick={() => navigate('/reception/queue')}
              >
                Live Queue
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Booking Form */}
      <Card className="mb-5">
        {loadingInit ? (
          <div className="py-12">
            <LoadingIndicator label="Loading doctors and schedule..." />
          </div>
        ) : (
          <form
            onSubmit={patientMode === 'new' ? handleSubmitNew : handleSubmitExisting}
            noValidate
            className="space-y-6"
          >
            {submitError && (
              <div
                role="alert"
                className="rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
              >
                {submitError}
              </div>
            )}

            {patientMode === 'new' ? (
              <div>
                <CardHeader
                  title="Patient Details"
                  subtitle="A unique Patient Code (PAT-YYYY-XXXX) is generated automatically by the backend"
                />
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <Input
                    label="Full Name"
                    required
                    placeholder="e.g., Aarav Patel"
                    className="lg:col-span-2"
                    value={newPatient.full_name}
                    onChange={(e) => setNewPatient((p) => ({ ...p, full_name: e.target.value }))}
                    error={errors.full_name}
                  />

                  <Input
                    label="Mobile Number"
                    required
                    placeholder="+919800000000"
                    value={newPatient.mobile_number}
                    onChange={(e) =>
                      setNewPatient((p) => ({ ...p, mobile_number: e.target.value }))
                    }
                    error={errors.mobile_number}
                  />

                  <Select
                    label="Gender"
                    required
                    options={GENDERS}
                    value={newPatient.gender}
                    onChange={(e) => setNewPatient((p) => ({ ...p, gender: e.target.value }))}
                  />

                  <Input
                    label="Date of Birth"
                    type="date"
                    max={today}
                    value={newPatient.date_of_birth}
                    onChange={(e) => handleDobChange(e.target.value)}
                    error={errors.date_of_birth}
                    hint={
                      newPatient.date_of_birth && !errors.date_of_birth
                        ? 'Verified DOB — Age auto-calculated'
                        : 'Optional if only Age is known'
                    }
                  />

                  <Input
                    label="Age (Years)"
                    type="number"
                    min="0"
                    max="150"
                    step="1"
                    required={!newPatient.date_of_birth}
                    disabled={Boolean(newPatient.date_of_birth) && !errors.date_of_birth}
                    placeholder="e.g., 34"
                    value={newPatient.age}
                    onChange={(e) => handleAgeChange(e.target.value)}
                    error={errors.age}
                    hint={
                      newPatient.date_of_birth && !errors.date_of_birth
                        ? 'Calculated from Date of Birth'
                        : 'Age alone cannot determine exact DOB; DOB stays blank.'
                    }
                  />

                  <Select
                    label="Blood Group (Optional)"
                    placeholder="Not specified"
                    options={BLOOD_GROUPS}
                    value={newPatient.blood_group}
                    onChange={(e) => setNewPatient((p) => ({ ...p, blood_group: e.target.value }))}
                  />

                  <Input
                    label="Emergency Contact (Optional)"
                    placeholder="Name & mobile number"
                    value={newPatient.emergency_contact}
                    onChange={(e) =>
                      setNewPatient((p) => ({ ...p, emergency_contact: e.target.value }))
                    }
                  />

                  <Input
                    label="Address"
                    placeholder="Street, area, city"
                    className="md:col-span-2 lg:col-span-4"
                    value={newPatient.address}
                    onChange={(e) => setNewPatient((p) => ({ ...p, address: e.target.value }))}
                  />
                </div>
              </div>
            ) : (
              <div>
                <CardHeader
                  title="Find Existing Patient"
                  subtitle="Search backend records by Patient Code, name, or mobile number"
                />
                <div className="relative mb-3 max-w-lg">
                  <Search className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={patientSearch}
                    onChange={(e) => setPatientSearch(e.target.value)}
                    placeholder="Search PAT-2026-0001, name, or mobile..."
                    className="w-full rounded-lg border border-line bg-surface pl-9 pr-9 py-2 text-sm text-ink focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                  />
                  {searchingPatients && (
                    <Loader2 className="h-4 w-4 animate-spin text-teal-600 absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {matchingPatients.length === 0 ? (
                  <p className="text-xs text-ink-muted mb-3">
                    {searchingPatients
                      ? 'Searching patients...'
                      : 'No matching active patients found.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mb-3">
                    {matchingPatients.map((p) => {
                      const active = selectedPatient?.id === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedPatient(p);
                            setErrors((prev) => ({ ...prev, patient_id: '' }));
                          }}
                          className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                            active
                              ? 'border-teal-600 bg-teal-50/70'
                              : 'border-line bg-[#F9FAFB] hover:bg-surface'
                          }`}
                        >
                          <p className="text-sm font-medium text-ink truncate">{p.full_name}</p>
                          <p className="text-[11px] text-ink-muted tabular-nums">
                            {p.patient_code} · {p.mobile_number}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}

                {errors.patient_id && (
                  <p className="text-xs text-danger mb-2">{errors.patient_id}</p>
                )}

                {selectedPatient && (
                  <div className="rounded-lg border border-teal-100 bg-teal-50/50 p-3.5 text-xs grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <p className="text-ink-muted">Patient Name</p>
                      <p className="font-medium text-ink mt-0.5">{selectedPatient.full_name}</p>
                    </div>
                    <div>
                      <p className="text-ink-muted">Patient ID</p>
                      <p className="font-medium text-ink tabular-nums mt-0.5">
                        {selectedPatient.patient_code}
                      </p>
                    </div>
                    <div>
                      <p className="text-ink-muted">Age / Gender</p>
                      <p className="font-medium text-ink capitalize mt-0.5">
                        {selectedPatient.age != null ? `${selectedPatient.age} yrs` : '—'} ·{' '}
                        {capitalize(selectedPatient.gender || '—')}
                      </p>
                    </div>
                    <div>
                      <p className="text-ink-muted">Mobile</p>
                      <p className="font-medium text-ink tabular-nums mt-0.5">
                        {selectedPatient.mobile_number}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Appointment Details */}
            <div className="pt-5 border-t border-line">
              <CardHeader
                title="Appointment Details"
                subtitle="If the selected time is already booked for this doctor, the backend automatically assigns the next free minute."
              />
              {activeDoctors.length === 0 ? (
                <div className="rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2.5 text-xs text-warning">
                  No active doctors found. Add or activate a doctor in{' '}
                  <button
                    type="button"
                    className="underline font-medium"
                    onClick={() => navigate('/reception/doctors')}
                  >
                    Manage Doctors
                  </button>{' '}
                  first.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <Select
                    label="Select Doctor"
                    required
                    value={appointment.doctor_id}
                    onChange={(e) => handleDoctorChange(e.target.value)}
                    options={activeDoctors.map((d) => ({
                      value: String(d.id),
                      label: `${d.full_name} (${d.department})`,
                    }))}
                    error={errors.doctor_id}
                  />
                  <Input
                    label="Appointment Date"
                    type="date"
                    required
                    min={today}
                    value={appointment.appointment_date}
                    onChange={(e) =>
                      setAppointment((p) => ({ ...p, appointment_date: e.target.value }))
                    }
                    error={errors.appointment_date}
                  />
                  <Input
                    label="Appointment Time"
                    type="time"
                    required
                    value={appointment.time_slot}
                    onChange={(e) =>
                      setAppointment((p) => ({ ...p, time_slot: e.target.value }))
                    }
                    hint="Auto-shifts +1 min if busy"
                    error={errors.time_slot}
                    inputClassName="tabular-nums"
                  />
                  <Input
                    label="Consultation Fee (INR)"
                    type="number"
                    min="0"
                    step="0.01"
                    value={appointment.consultation_fee}
                    onChange={(e) =>
                      setAppointment((p) => ({ ...p, consultation_fee: e.target.value }))
                    }
                    hint={
                      selectedDoctor
                        ? `Standard: ${formatCurrency(selectedDoctor.consultation_fee, 'INR')}`
                        : ''
                    }
                    inputClassName="tabular-nums"
                  />
                  <Input
                    label="Reason for Visit"
                    required
                    placeholder="e.g., Fever and cough, blood pressure review, routine checkup"
                    className="md:col-span-2 lg:col-span-4"
                    value={appointment.reason}
                    onChange={(e) =>
                      setAppointment((p) => ({ ...p, reason: e.target.value }))
                    }
                    error={errors.reason}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-line">
              <div className="text-[11px] text-ink-muted">
                {hasDraftData
                  ? 'Draft auto-saved in this tab session.'
                  : 'No patient record is saved until you submit.'}
              </div>
              <div className="flex items-center gap-2.5">
                <Button
                  variant="outline"
                  disabled={submitting}
                  icon={RotateCcw}
                  onClick={() => clearDraftAndReset(hasDraftData)}
                >
                  {hasDraftData ? 'Clear Draft' : 'Clear'}
                </Button>
                <Button
                  type="submit"
                  variant="secondary"
                  size="lg"
                  loading={submitting}
                  disabled={submitting || activeDoctors.length === 0}
                  icon={patientMode === 'new' ? UserPlus : CalendarPlus}
                >
                  {patientMode === 'new'
                    ? 'Register Patient & Book Appointment'
                    : 'Book Appointment'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </Card>

      {/* Today's Booked Visits */}
      <Card>
        <CardHeader
          title="Today's Booked Visits"
          subtitle="Live data from MySQL — click Mark Completed once consultation finishes"
          action={
            <Button
              variant="ghost"
              size="xs"
              iconRight={ArrowRight}
              onClick={() => navigate('/reception/queue')}
            >
              Open Live Queue
            </Button>
          }
        />
        <DataTable
          columns={recentColumns}
          data={todaysBookings}
          dense
          emptyTitle="No appointments booked today yet"
          emptyDescription="Use the form above to register and book a patient."
        />
      </Card>
    </div>
  );
}
