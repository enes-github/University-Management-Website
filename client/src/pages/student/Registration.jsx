import RegistrationBoard from '../../components/RegistrationBoard.jsx';
import { ContactCard } from '../../components/OfficeHours.jsx';
import { useApi } from '../../hooks.js';
import { Loader, PageHeader, SaveBar } from '../../components/ui.jsx';
import { ACTIVE } from '../../registrationRules.js';
import { useRegistrationPlan } from '../../registrationPlan.js';

// Courses are added to a draft plan in the browser and sent to the advisor in one go.
export default function Registration() {
  const plan = useRegistrationPlan();
  const advisor = useApi('/student/advisor');
  const { term, load, sections } = plan;

  const mine = sections.filter((s) => ACTIVE.includes(s.status));
  const totalCredits = mine.reduce((sum, s) => sum + s.credits, 0);
  const totalEcts = mine.reduce((sum, s) => sum + s.ects, 0);
  const summary = [
    plan.added.length > 0 && `Adding ${plan.added.map((s) => s.code).join(', ')}`,
    plan.removed.length > 0 && `dropping ${plan.removed.map((s) => s.code).join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <PageHeader
        title="Course Registration"
        subtitle={term && load && `${term.name} · ${mine.length} of ${load.maxCourses} courses · ${totalCredits} credits · ${totalEcts} ECTS`}
      >
        {term && (
          <span className={`pill ${term.registrationOpen ? 'pill-open' : 'pill-closed'}`}>
            Registration {term.registrationOpen ? 'open' : 'closed'}
          </span>
        )}
      </PageHeader>

      <ContactCard heading="Your advisor approves this plan" person={advisor.data} compact />

      <Loader state={plan.offered} rows={6}>
        {plan.offered.data && (
          <RegistrationBoard
            sections={sections}
            transcript={plan.transcript.data}
            canEdit={term.registrationOpen}
            busy={plan.busy}
            onAdd={(s) => plan.add(s.id)}
            onDrop={(s) => plan.remove(s.id)}
            addLabel="Add"
            addHint="Add to your plan; nothing is sent until you press Send to advisor"
            load={load}
            recommended={{ electiveSlots: plan.electiveSlots, onSetPlan: plan.setPlan }}
          />
        )}
      </Loader>
      <p className="muted small">
        Click a row for course details. Choose your courses, then press <strong>Send to advisor</strong>: your academic advisor
        approves the new ones.
      </p>
      <SaveBar
        changed={plan.changed}
        busy={plan.busy}
        onSave={plan.submit}
        onDiscard={plan.discard}
        noun="change"
        saveLabel="Send to advisor"
        summary={plan.changed ? summary : undefined}
      />
    </>
  );
}
