using System;
using System.Collections.Generic;

namespace BillWorkflow.Common.Contracts
{
    // One navigation step can contain one or several independent lookup decisions.
    public class BillReferenceStep
    {
        public string StepKey { get; set; }
        public IReadOnlyList<BillReferenceLookup> Lookups { get; set; }
    }

    public class BillReferenceStepResolution
    {
        public Guid BillReviewId { get; set; }
        public int Version { get; set; }
        public string StepKey { get; set; }
        public IReadOnlyList<BillReferenceResolution> Lookups { get; set; }
    }
}
