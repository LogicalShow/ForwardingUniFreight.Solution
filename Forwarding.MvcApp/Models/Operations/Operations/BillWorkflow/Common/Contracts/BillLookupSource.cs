using System.Collections.Generic;

namespace BillWorkflow.Common.Contracts
{
    // Describes a scalar field or the positions supplying one grouped lookup.
    // FieldPath is descriptive metadata.
    public class BillLookupSource
    {
        public BillLookupSource()
        {
            ItemIndexes = new List<int>();
        }

        public BillLookupSource(string fieldPath) : this()
        {
            FieldPath = fieldPath;
        }

        public string FieldPath { get; set; }
        public List<int> ItemIndexes { get; set; }
    }
}
