import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DAY_NAMES, todayNumber } from './ui.jsx';

const FIRST_HOUR = 8;
const LAST_HOUR = 19;
const HOUR_HEIGHT = 88; // px: tall enough for a 45-minute class to show its code, time and room

const toMinutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

// Each course gets its own colour, picked from its code so it stays the same everywhere.
const COLOURS = ['blue', 'teal', 'violet', 'orange', 'pink', 'green', 'indigo'];
const colourFor = (code) => COLOURS[[...code].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLOURS.length];

function useNowMinutes() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now.getHours() * 60 + now.getMinutes();
}

/**
 * Monday–Friday timetable.
 * sections: [{ id, code, room, status, meetings }] — status 'pending' is striped, 'preview' is a dashed ghost,
 *   'office' is a staff member's office hours (grey, not a class).
 * linkTo: optional (section) => url; makes blocks clickable.
 */
export default function WeeklySchedule({ sections, linkTo }) {
  const navigate = useNavigate();
  const nowMinutes = useNowMinutes();
  const today = todayNumber();
  const hours = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) => FIRST_HOUR + i);
  const height = hours.length * HOUR_HEIGHT;
  const nowTop = ((nowMinutes - FIRST_HOUR * 60) / 60) * HOUR_HEIGHT;
  const showNow = nowTop >= 0 && nowTop <= height;

  return (
    <div className="timetable">
      <div className="timetable-hours" style={{ height }}>
        {hours.map((h) => (
          <span key={h} style={{ top: (h - FIRST_HOUR) * HOUR_HEIGHT }}>
            {String(h).padStart(2, '0')}:00
          </span>
        ))}
      </div>
      {DAY_NAMES.slice(0, 5).map((dayName, index) => {
        const day = index + 1;
        return (
          <div key={dayName} className={`timetable-day ${day === today ? 'is-today' : ''}`}>
            <div className="timetable-day-name">{dayName}</div>
            <div className="timetable-column" style={{ height, backgroundSize: `100% ${HOUR_HEIGHT}px` }}>
              {day === today && showNow && <div className="timetable-now" style={{ top: nowTop }} />}
              {sections.flatMap((section) =>
                section.meetings
                  .filter((m) => m.day === day)
                  .map((m) => {
                    const start = toMinutes(m.startTime) - FIRST_HOUR * 60;
                    const length = toMinutes(m.endTime) - toMinutes(m.startTime);
                    const url = linkTo?.(section);
                    const room = m.room ?? section.room; // a lab may be held in its own room
                    const live = day === today && nowMinutes >= toMinutes(m.startTime) && nowMinutes < toMinutes(m.endTime);
                    return (
                      <div
                        key={`${section.id}-${m.day}-${m.startTime}`}
                        className={[
                          'timetable-block',
                          section.status === 'office' ? 'is-office' : `colour-${colourFor(section.code)}`,
                          section.status === 'pending' && 'is-pending',
                          section.status === 'preview' && 'is-preview',
                          section.clash && 'is-clash',
                          url && 'is-link',
                          live && 'is-live',
                          m.type === 'lab' && 'is-lab',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={{ top: (start / 60) * HOUR_HEIGHT, height: (length / 60) * HOUR_HEIGHT - 2 }}
                        title={`${section.code}${m.type === 'lab' ? ' (lab)' : ''}${section.title ? ` — ${section.title}` : ''}\n${m.startTime}–${m.endTime}${room ? ` · ${room}` : ''}`}
                        onClick={url ? () => navigate(url) : undefined}
                        role={url ? 'link' : undefined}
                      >
                        <strong>
                          {section.code}
                          {m.type === 'lab' && <em className="lab-tag">Lab</em>}
                        </strong>
                        <span>
                          {m.startTime}–{m.endTime}
                        </span>
                        {room && <span>{room}</span>}
                        {live && <span className="live-dot">Now</span>}
                      </div>
                    );
                  }),
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
