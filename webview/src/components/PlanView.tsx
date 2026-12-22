import React from 'react';
import { PLAN_STEP_KINDS, type PlanStep, type QueryPlan } from '@shared/db/queryPlan';

const StepList: React.FC<{ steps: PlanStep[] }> = ({ steps }) => (
  <ul className="plan-list">
    {steps.map((step, i) => {
      const { label, hint, isSlow } = PLAN_STEP_KINDS[step.kind];
      return (
        <li key={i}>
          <div className={`plan-step ${isSlow ? 'plan-step-slow' : ''}`}>
            <span className={`pill ${isSlow ? 'pill-pk' : 'pill-muted'}`}>{label}</span>
            <code>{step.detail}</code>
            {hint && <span className="meta-text">{hint}</span>}
          </div>
          {step.children.length > 0 && <StepList steps={step.children} />}
        </li>
      );
    })}
  </ul>
);

export const PlanView: React.FC<{ plan: QueryPlan }> = ({ plan }) => {
  const names = [...new Set(plan.fullScans)].join(', ');
  return (
    <div className="plan-view">
      <h3>Query plan</h3>
      <p>
        {plan.steps.length === 0
          ? 'SQLite has no plan for this statement.'
          : plan.fullScans.length > 0
            ? `Reads all rows of: ${names}.`
            : 'No full scans of normal tables.'}
      </p>
      <StepList steps={plan.steps} />
    </div>
  );
};
